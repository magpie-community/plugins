import Cocoa
import ApplicationServices
import Foundation

let kMainWindowMinHeight: CGFloat = 200
let kSidebarScrollStep: Double = 0.08
let kSidebarMaxScrollSteps = 25
let kSidebarScrollSettleUs: UInt32 = 150_000
let kSidebarScrollRestoreUs: UInt32 = 100_000
let kConvSwitchTimeoutSec: Double = 2.0

struct SidebarConvItem {
    var id: String
    var desc: String
    var badge: ConversationBadge
    var element: AXUIElement
}

func getGeminiApp() -> NSRunningApplication? {
    return NSRunningApplication.runningApplications(withBundleIdentifier: kGeminiBundleID).first
}

/// 仅在 explicit-setup 策略下允许冷启动 Gemini.app；strict-background 严格拒绝自动启动。
func resolveGeminiApp(policy: RunPolicy) -> (app: NSRunningApplication?, error: String?, code: HelperExitCode) {
    if let running = getGeminiApp() {
        return (running, nil, .ok)
    }
    guard FileManager.default.fileExists(atPath: kGeminiAppPath) else {
        return (nil, "未安装 /Applications/Gemini.app", .appUnavailable)
    }
    if policy == .strictBackground {
        return (nil, "strict-background 策略禁止自动启动未运行的 Gemini.app，请先手动打开 Gemini.app 后重试", .strictBackgroundBlocked)
    }
    _ = runProcessSilent("/usr/bin/open", ["-g", "-j", "-a", kGeminiAppPath])
    _ = waitUntil(timeoutSec: 15.0, intervalMs: 250) { getGeminiApp() != nil }
    usleep(800_000)
    if let app = getGeminiApp() {
        return (app, nil, .ok)
    }
    return (nil, "启动 /Applications/Gemini.app 超时", .appUnavailable)
}

/// 严格定位唯一 Gemini 主窗口：若存在多个同名主窗口（或多个无名标准窗口歧义），保守返回 nil 绝不盲选首个候选！
func getMainWindow(_ axApp: AXUIElement) -> AXUIElement? {
    let windows = axAttr(axApp, kAXWindowsAttribute) as? [AXUIElement] ?? []
    let candidates = windows.filter { w in
        let sub = axString(w, kAXSubroleAttribute)
        let id = axString(w, "AXIdentifier")
        if sub != "AXStandardWindow" || id == "open-panel" { return false }
        if let f = axFrame(w), f.height < kMainWindowMinHeight { return false }
        return true
    }
    let named = candidates.filter {
        let t = axString($0, kAXTitleAttribute)
        return t == "Gemini" || t.hasPrefix("Gemini -") || t.hasPrefix("Gemini –") || t.hasPrefix("Gemini —")
    }
    if named.count == 1 {
        return named[0]
    }
    if named.count > 1 {
        return nil
    }
    return candidates.count == 1 ? candidates[0] : nil
}

/// 仅在 explicit-setup 下允许无主窗口时建窗；strict-background 严格禁止打开窗口或发 newchat。
func resolveMainWindow(_ axApp: AXUIElement, app: NSRunningApplication, policy: RunPolicy) -> (window: AXUIElement?, error: String?, code: HelperExitCode) {
    if let mw = getMainWindow(axApp) {
        return (mw, nil, .ok)
    }
    if policy == .strictBackground {
        return (nil, "strict-background 策略禁止在无主窗口时自动建窗或调用 newchat，请先保留 Gemini 主窗口（可隐藏或最小化）", .strictBackgroundBlocked)
    }
    let wasHidden = app.isHidden
    var created = false
    if let mb = axElementAttr(axApp, kAXMenuBarAttribute) {
        let openTitles = Set(["打开应用", "Open App", "Open Gemini"])
        if let openItem = axFind(mb, maxDepth: 4, pred: { openTitles.contains(axString($0, kAXTitleAttribute)) }) {
            axPress(openItem)
            created = waitUntil(timeoutSec: 5.0, intervalMs: 120) { getMainWindow(axApp) != nil }
        }
    }
    if !created {
        _ = runProcessSilent("/usr/bin/open", ["-g", "googlegemini://newchat"])
        created = waitUntil(timeoutSec: 8.0, intervalMs: 150) { getMainWindow(axApp) != nil }
    }
    guard let mw = getMainWindow(axApp) else {
        return (nil, "未能打开 Gemini 主窗口", .appUnavailable)
    }
    if wasHidden {
        _ = AXUIElementSetAttributeValue(axApp, kAXHiddenAttribute as CFString, kCFBooleanTrue)
    } else {
        _ = AXUIElementSetAttributeValue(mw, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
    }
    return (getMainWindow(axApp) ?? mw, nil, .ok)
}

func findSplitGroupChildren(_ mw: AXUIElement) -> [AXUIElement] {
    guard let split = axFind(mw, maxDepth: 4, pred: { axString($0, kAXRoleAttribute) == "AXSplitGroup" }) else {
        return []
    }
    return axChildren(split)
}

func findSidebarContainer(_ mw: AXUIElement) -> AXUIElement? {
    let panes = findSplitGroupChildren(mw).filter { axString($0, kAXRoleAttribute) != "AXSplitter" }
    return panes.first
}

func findContentContainer(_ mw: AXUIElement) -> AXUIElement? {
    let panes = findSplitGroupChildren(mw).filter { axString($0, kAXRoleAttribute) != "AXSplitter" }
    return panes.count >= 2 ? panes[1] : nil
}

/// 严格三态定位会话正文内容容器（跳过 macOS AXSplitGroup 中的 AXSplitter 分隔条）：
/// 定位 AXSplitGroup 或读取其子节点/角色遇 AXError/畸形数组时返回 .uncertain，绝不静默折叠！
func findContentContainerStrict(_ mw: AXUIElement) -> AXStrictSearchResult {
    let splitRes = axFindStrictChecked(mw, maxDepth: 4, pred: { el in
        switch axReadString(el, kAXRoleAttribute) {
        case .value(let role):
            return .matched(role == "AXSplitGroup")
        case .missing:
            return .matched(false)
        case .failure(let err):
            return err == .attributeUnsupported ? .matched(false) : .uncertain(err)
        }
    })
    switch splitRes {
    case .notFound:
        return .notFound
    case .uncertain(let err):
        return .uncertain(err)
    case .found(let split):
        var raw: AnyObject?
        let err = AXUIElementCopyAttributeValue(split, kAXChildrenAttribute as CFString, &raw)
        if err != .success {
            if err == .noValue || err == .attributeUnsupported {
                return .notFound
            }
            return .uncertain(err)
        }
        guard let rawVal = raw else { return .notFound }
        guard let arr = rawVal as? [AnyObject] else { return .uncertain(.illegalArgument) }
        let children = arr.compactMap { axAsElement($0) }
        if children.count != arr.count {
            return .uncertain(.illegalArgument)
        }
        var panes: [AXUIElement] = []
        for child in children {
            switch axReadString(child, kAXRoleAttribute) {
            case .value(let role):
                if role != "AXSplitter" {
                    panes.append(child)
                }
            case .missing:
                panes.append(child)
            case .failure(let rErr):
                if rErr == .attributeUnsupported {
                    panes.append(child)
                } else {
                    return .uncertain(rErr)
                }
            }
        }
        return panes.count >= 2 ? .found(panes[1]) : .notFound
    }
}

/// 严格验证 node 的祖先链严格归属于 ancestor 内部（遇到属性读失败保守返回 false）。
func isDescendantStrict(_ node: AXUIElement, of ancestor: AXUIElement, maxHops: Int = 20) -> Bool {
    if CFEqual(node, ancestor) { return true }
    var cur = node
    for _ in 0..<maxHops {
        switch axReadAttr(cur, kAXParentAttribute) {
        case .value(let obj):
            guard let parent = axAsElement(obj) else { return false }
            if CFEqual(parent, ancestor) { return true }
            cur = parent
        case .missing, .failure(_):
            return false
        }
    }
    return false
}

/// 对齐 Gemini.app v1.153 Mach-O `ConversationStatusBadge` 五种徽标态的严格解析：
/// - 彻底移除任何 `hasPrefix` 模糊匹配；
/// - 仅按标准分隔符拆段后精确匹配尾段（或单段整串）的完整徽标词；
/// - 若非尾段与其他段出现相互冲突的状态词，保守返回 `.unknown`，杜绝普通会话标题误分类！
func classifySidebarBadge(_ desc: String) -> ConversationBadge {
    let trimmed = desc.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return .none }

    let seps = CharacterSet(charactersIn: "，,·|\n；;")
    let segments = trimmed
        .components(separatedBy: seps)
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        .filter { !$0.isEmpty }
    guard let lastSeg = segments.last else { return .none }

    let pendingExact: Set<String> = [
        "将在恢复联网后发送",
        "等待发送",
        "待发送",
        "will send when back online",
        "pending send",
        "queued to send",
    ]
    let failedExact: Set<String> = [
        "发送失败",
        "任务失败",
        "失败",
        "failed",
        "failed to send",
        "task failed",
        "could not complete",
    ]
    let attentionExact: Set<String> = [
        "需要注意",
        "需要确认",
        "needs attention",
        "requires attention",
    ]
    let inProgressExact: Set<String> = [
        "进行中",
        "正在生成",
        "正在运行",
        "in progress",
        "running",
        "working",
        "generating",
    ]
    let unreadExact: Set<String> = [
        "未读",
        "有新消息",
        "unread",
    ]

    func exactBadge(for seg: String) -> ConversationBadge? {
        if pendingExact.contains(seg) { return .pendingSend }
        if failedExact.contains(seg) { return .failed }
        if attentionExact.contains(seg) { return .needsAttention }
        if inProgressExact.contains(seg) { return .inProgress }
        if unreadExact.contains(seg) { return .unread }
        return nil
    }

    // 收集所有恰好等于完整状态词的语义段：若存在两个及以上相互冲突的状态段，保守返回 .unknown
    let matchedBadges = segments.compactMap { exactBadge(for: $0) }
    let uniqueMatched = Set(matchedBadges)
    if uniqueMatched.count > 1 {
        return .unknown
    }
    // 仅接受单段精确匹配或尾段精确匹配（避免把前段标题当作状态徽标）
    if let tailBadge = exactBadge(for: lastSeg) {
        return tailBadge
    }
    return .none
}

/// 严格从侧边栏会话按钮读取 AXDescription 与徽标：AX 属性读取失败必须返回 .unknown，绝不静默当成 .none！
func readSidebarItemDescriptionAndBadge(_ btn: AXUIElement) -> (desc: String, badge: ConversationBadge) {
    switch axReadString(btn, kAXDescriptionAttribute) {
    case .value(let raw):
        return (raw, classifySidebarBadge(raw))
    case .missing:
        // 若 description 缺失，再验证该元素至少能读出 AXIdentifier（否则视作 AX 失效返回 .unknown）
        if case .value(_) = axReadString(btn, "AXIdentifier") {
            return ("", .none)
        }
        return ("", .unknown)
    case .failure(_):
        return ("", .unknown)
    }
}

/// 纯函数：判断给定徽标态是否可作为「确认已停止」的稳定非活跃态（明确排斥 pendingSend / unknown / inProgress / needsAttention）。
func isStableStoppedBadge(_ badge: ConversationBadge) -> Bool {
    return badge == .none || badge == .unread || badge == .failed
}

/// 纯函数：检查当前账号已授权目录列表中是否存在与目标目录同 basename 的歧义路径。
func hasDuplicateFolderBasename(targetCanonical: String, connectedFolders: [String]) -> Bool {
    let base = URL(fileURLWithPath: targetCanonical).lastPathComponent
    guard !base.isEmpty else { return false }
    let matches = Set(connectedFolders.map { canonicalPath($0) }).filter {
        URL(fileURLWithPath: $0).lastPathComponent == base
    }
    return matches.count > 1
}

func hasAnySidebarConversation(_ mw: AXUIElement) -> Bool {
    let root = findSidebarContainer(mw) ?? mw
    let depthLimit = (root === mw) ? 16 : 12
    return axFind(root, maxDepth: depthLimit, pred: { el in
        axString(el, kAXRoleAttribute) == "AXButton" &&
        axString(el, "AXIdentifier").hasPrefix("sidebar.conversation.")
    }) != nil
}

/// strict-background 严禁主动展开被用户折叠的侧栏；仅 explicit-setup 允许按 sidebar_toggle。
func checkOrEnsureSidebarVisible(_ axApp: AXUIElement, policy: RunPolicy) -> (ok: Bool, error: String?, code: HelperExitCode) {
    guard let mw = getMainWindow(axApp) else {
        return (false, "主窗口不可用", .appUnavailable)
    }
    if hasAnySidebarConversation(mw) {
        return (true, nil, .ok)
    }
    if policy == .strictBackground {
        return (false, "strict-background 策略禁止自动展开已折叠的侧边栏，请在 Gemini.app 中保持侧边栏可见", .strictBackgroundBlocked)
    }
    if let toggle = axFind(mw, maxDepth: 10, pred: { axString($0, "AXIdentifier") == "sidebar_toggle" }) {
        axPress(toggle)
        let ok = waitUntil(timeoutSec: 1.5, intervalMs: 80) {
            guard let w = getMainWindow(axApp) else { return false }
            return hasAnySidebarConversation(w)
        }
        if ok { return (true, nil, .ok) }
    }
    return (false, "未能展开或读取 Gemini 侧边栏会话列表", .appUnavailable)
}

func listSidebarConversations(_ mw: AXUIElement) -> [SidebarConvItem] {
    let root = findSidebarContainer(mw) ?? mw
    let depthLimit = (root === mw) ? 16 : 12
    var buttons: [AXUIElement] = []
    axFindAll(root, maxDepth: depthLimit, pred: { el in
        axString(el, kAXRoleAttribute) == "AXButton" &&
        axString(el, "AXIdentifier").hasPrefix("sidebar.conversation.")
    }, out: &buttons)
    return buttons.map { btn in
        let parsed = readSidebarItemDescriptionAndBadge(btn)
        return SidebarConvItem(
            id: axString(btn, "AXIdentifier"),
            desc: parsed.desc,
            badge: parsed.badge,
            element: btn
        )
    }
}

func findSidebarConversationById(_ mw: AXUIElement, convId: String) -> SidebarConvItem? {
    let root = findSidebarContainer(mw) ?? mw
    let depthLimit = (root === mw) ? 16 : 12
    guard let btn = axFind(root, maxDepth: depthLimit, pred: { el in
        axString(el, kAXRoleAttribute) == "AXButton" &&
        axString(el, "AXIdentifier") == convId
    }) else {
        return nil
    }
    let parsed = readSidebarItemDescriptionAndBadge(btn)
    return SidebarConvItem(id: convId, desc: parsed.desc, badge: parsed.badge, element: btn)
}

func isElementOrRowSelected(_ btn: AXUIElement) -> Bool {
    if axBool(btn, kAXSelectedAttribute) == true { return true }
    if axBool(btn, kAXValueAttribute) == true || axString(btn, kAXValueAttribute) == "1" { return true }
    var cur: AXUIElement? = btn
    for _ in 0..<3 {
        guard let parent = cur.flatMap({ axParent($0) }) else { break }
        let role = axString(parent, kAXRoleAttribute)
        if role == "AXRow" || role == "AXCell" || role == "AXGroup" {
            if axBool(parent, kAXSelectedAttribute) == true { return true }
        }
        if role == "AXOutline" || role == "AXScrollArea" { break }
        cur = parent
    }
    return false
}

func findSidebarScrollArea(_ mw: AXUIElement) -> AXUIElement? {
    if let sidebar = findSidebarContainer(mw),
       let area = axFind(sidebar, maxDepth: 6, pred: { axString($0, kAXRoleAttribute) == "AXScrollArea" }) {
        return area
    }
    return axFind(mw, maxDepth: 14, pred: { el in
        guard axString(el, kAXRoleAttribute) == "AXScrollArea" else { return false }
        return axFind(el, maxDepth: 4, pred: { axString($0, kAXRoleAttribute) == "AXOutline" }) != nil
    })
}

func findSidebarVerticalScrollBar(_ mw: AXUIElement) -> AXUIElement? {
    guard let area = findSidebarScrollArea(mw) else { return nil }
    if let bar = axElementAttr(area, kAXVerticalScrollBarAttribute) {
        return bar
    }
    return axFind(area, maxDepth: 3, pred: { el in
        axString(el, kAXRoleAttribute) == "AXScrollBar" &&
        axString(el, kAXOrientationAttribute) == "AXVerticalOrientation"
    })
}

func readSidebarScrollPos(_ mw: AXUIElement) -> Double? {
    guard let sb = findSidebarVerticalScrollBar(mw) else { return nil }
    return axDouble(sb, kAXValueAttribute)
}

@discardableResult
func setSidebarScrollPos(_ mw: AXUIElement, value: Double) -> Bool {
    guard let sb = findSidebarVerticalScrollBar(mw) else { return false }
    let clamped = min(1.0, max(0.0, value))
    return AXUIElementSetAttributeValue(sb, kAXValueAttribute as CFString, NSNumber(value: clamped) as CFTypeRef) == .success
}

struct SidebarScrollSearch {
    var item: SidebarConvItem?
    var scrolled: Bool
    var scrollBefore: Double?
}

func findSidebarConversationWithScroll(_ axApp: AXUIElement, convId: String) -> SidebarScrollSearch {
    guard let mw = getMainWindow(axApp) else {
        return SidebarScrollSearch(item: nil, scrolled: false, scrollBefore: nil)
    }
    let scrollBefore = readSidebarScrollPos(mw)
    if let direct = findSidebarConversationById(mw, convId: convId) {
        return SidebarScrollSearch(item: direct, scrolled: false, scrollBefore: scrollBefore)
    }
    guard let origPos = scrollBefore else {
        return SidebarScrollSearch(item: nil, scrolled: false, scrollBefore: nil)
    }

    var targets: [Double] = []
    var pos = origPos + kSidebarScrollStep
    while pos < 1.0 && targets.count < kSidebarMaxScrollSteps {
        targets.append(pos)
        pos += kSidebarScrollStep
    }
    if origPos < 1.0 && targets.count < kSidebarMaxScrollSteps {
        targets.append(1.0)
    }
    if origPos > 0.0 && targets.count < kSidebarMaxScrollSteps {
        var topPos = 0.0
        while topPos < origPos && targets.count < kSidebarMaxScrollSteps {
            targets.append(topPos)
            topPos += kSidebarScrollStep
        }
    }

    var didScroll = false
    for target in targets {
        guard let wNow = getMainWindow(axApp) else { break }
        if !setSidebarScrollPos(wNow, value: target) { break }
        didScroll = true
        usleep(kSidebarScrollSettleUs)
        guard let wAfter = getMainWindow(axApp) else { break }
        if let found = findSidebarConversationById(wAfter, convId: convId) {
            _ = AXUIElementPerformAction(found.element, "AXScrollToVisible" as CFString)
            return SidebarScrollSearch(item: found, scrolled: didScroll, scrollBefore: scrollBefore)
        }
    }
    return SidebarScrollSearch(item: nil, scrolled: didScroll, scrollBefore: scrollBefore)
}

func restoreSidebarScroll(_ axApp: AXUIElement, search: SidebarScrollSearch) {
    guard search.scrolled, let orig = search.scrollBefore, let mw = getMainWindow(axApp) else { return }
    _ = setSidebarScrollPos(mw, value: orig)
    usleep(kSidebarScrollRestoreUs)
}

func selectConversationStrict(_ axApp: AXUIElement, convId: String, item: SidebarConvItem) -> (ok: Bool, axErr: AXError?) {
    if isElementOrRowSelected(item.element) {
        return (true, nil)
    }
    let err = axPress(item.element)
    let confirmed = waitUntil(timeoutSec: kConvSwitchTimeoutSec, intervalMs: 60) {
        guard let w = getMainWindow(axApp),
              let cur = findSidebarConversationById(w, convId: convId) else { return false }
        return isElementOrRowSelected(cur.element)
    }
    if confirmed {
        usleep(120_000)
        return (true, nil)
    }
    return (false, err == .success ? nil : err)
}

// MARK: - Composer & Folder Chip Locators

func findComposerTextArea(_ mw: AXUIElement) -> AXUIElement? {
    let root = findContentContainer(mw) ?? mw
    let depth = (root === mw) ? 20 : 16
    return axFind(root, maxDepth: depth, pred: { el in
        guard axString(el, kAXRoleAttribute) == "AXTextArea" else { return false }
        let desc = axString(el, kAXDescriptionAttribute)
        let help = axString(el, kAXHelpAttribute)
        return desc.contains("分配任务") || desc.contains("接下来做什么") || desc.contains("问问") ||
               desc.contains("Assign") || desc.contains("Ask") || desc.lowercased().contains("what's next") ||
               help.contains("Gemini")
    })
}

func findSendButton(in container: AXUIElement, maxDepth: Int = 16) -> AXUIElement? {
    return axFind(container, maxDepth: maxDepth, pred: { axString($0, "AXIdentifier") == "send_button" })
}

func hasStopButton(_ mw: AXUIElement) -> Bool {
    let root = findContentContainer(mw) ?? mw
    let depth = (root === mw) ? 18 : 14
    return axFind(root, maxDepth: depth, pred: { axString($0, "AXIdentifier") == "stop_button" }) != nil
}

func findFolderButton(_ mw: AXUIElement) -> AXUIElement? {
    let root = findContentContainer(mw) ?? mw
    let depth = (root === mw) ? 16 : 14
    return axFind(root, maxDepth: depth, pred: { el in
        guard axString(el, kAXRoleAttribute) == "AXButton" else { return false }
        let d = axString(el, kAXDescriptionAttribute)
        return d == "文件夹" || d == "Folders" || d == "Folder"
    })
}

func isRemoveFolderButton(_ el: AXUIElement) -> Bool {
    guard axString(el, kAXRoleAttribute) == "AXButton" else { return false }
    let h = axString(el, kAXHelpAttribute)
    let d = axString(el, kAXDescriptionAttribute)
    return h == "移除此选择" || h == "Remove this selection" || (d == "移除" && h.contains("选择"))
}

func hasRemoveFolderButton(_ mw: AXUIElement) -> Bool {
    let root = findContentContainer(mw) ?? mw
    let depth = (root === mw) ? 16 : 14
    return axFind(root, maxDepth: depth, pred: { isRemoveFolderButton($0) }) != nil
}

/// 严格三态探测 stop_button：任一层内容容器或深层子节点/属性读取遇 AXError 均返回 nil（不确定），绝不误判“无停止按钮”！
func hasStopButtonStrict(_ mw: AXUIElement) -> Bool? {
    let content: AXUIElement
    switch findContentContainerStrict(mw) {
    case .found(let c):
        content = c
    case .notFound, .uncertain(_):
        return nil
    }
    switch axFindStrictChecked(content, maxDepth: 14, pred: { el in
        // 仅对 AXButton 读取 AXIdentifier：macOS AppKit/SwiftUI 中 AXTextArea/AXGroup 对 AXIdentifier 常返回 kAXErrorFailure(-25200)
        switch axReadString(el, kAXRoleAttribute) {
        case .value(let role):
            guard role == "AXButton" else { return .matched(false) }
        case .missing:
            return .matched(false)
        case .failure(let rErr):
            return rErr == .attributeUnsupported ? .matched(false) : .uncertain(rErr)
        }
        switch axReadString(el, "AXIdentifier") {
        case .value(let ident):
            return .matched(ident == "stop_button")
        case .missing:
            return .matched(false)
        case .failure(let err):
            if err == .attributeUnsupported {
                return .matched(false)
            }
            return .uncertain(err)
        }
    }) {
    case .found(_):
        return true
    case .notFound:
        return false
    case .uncertain(_):
        return nil
    }
}

/// 纯函数校验账号契约：当上层传入 expectedAccount 时，当前识别账号必须完全一致，绝不跨账号操作！
func matchesExpectedAccount(_ expectedAccount: String, actualAccount: String?) -> Bool {
    let exp = expectedAccount.trimmingCharacters(in: .whitespacesAndNewlines)
    if exp.isEmpty { return true }
    guard let act = actualAccount?.trimmingCharacters(in: .whitespacesAndNewlines), !act.isEmpty else {
        return false
    }
    return exp == act
}

/// 严格校验目标目录挂载标签：
/// 1. 仅允许在 chip 的直接父容器（1 层）内同时绑定唯一该 chip 与其“移除此选择”按钮，绝不借用上层共享祖先的按钮；
/// 2. 若调用方传入 expectedCanonicalPath（同名 basename 歧义场景），必须在同一直接容器内发现精确相等（==）的完整规范路径！
func hasExactFolderChip(_ mw: AXUIElement, expectedName: String, expectedCanonicalPath: String? = nil) -> Bool {
    let content = findContentContainer(mw) ?? mw
    let depth = (content === mw) ? 16 : 14
    var chips: [AXUIElement] = []
    axFindAll(content, maxDepth: depth, pred: { el in
        guard axString(el, kAXRoleAttribute) == "AXButton" else { return false }
        let d = axString(el, kAXDescriptionAttribute)
        let h = axString(el, kAXHelpAttribute)
        return d == expectedName && h == expectedName
    }, out: &chips)

    for chip in chips {
        guard let directParent = axParent(chip), !CFEqual(directParent, mw) else { continue }
        // 真实 SwiftUI 将工具栏按钮与快捷建议卡片拍平在同级 AXScrollArea 内：
        // 要求直接父容器内仅有唯一 1 个“移除此选择”按钮，且该按钮与目标目录 chip 严格紧邻（索引差 == 1），防止串配其他标签或建议卡片！
        let siblings = axChildren(directParent)
        let removeIndices = siblings.enumerated().compactMap { isRemoveFolderButton($0.element) ? $0.offset : nil }
        guard removeIndices.count == 1, let remIdx = removeIndices.first else { continue }
        guard let chipIdx = siblings.firstIndex(where: { CFEqual($0, chip) }),
              abs(chipIdx - remIdx) == 1 else { continue }

        if let expPath = expectedCanonicalPath, !expPath.isEmpty {
            let expCanon = canonicalPath(expPath)
            // 仅接受直接容器内节点属性与目标完整规范路径精确相等（==），严禁松散 contains！
            let exactPathMatch = siblings.contains { node in
                [kAXHelpAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXTitleAttribute].contains { attr in
                    let raw = axString(node, attr).trimmingCharacters(in: .whitespacesAndNewlines)
                    return !raw.isEmpty && (raw == expCanon || canonicalPath(raw) == expCanon)
                }
            }
            if exactPathMatch { return true }
        } else {
            return true
        }
    }
    return false
}

func isInTaskMode(_ mw: AXUIElement) -> Bool {
    if findFolderButton(mw) != nil { return true }
    if hasRemoveFolderButton(mw) { return true }
    if let ta = findComposerTextArea(mw) {
        let d = axString(ta, kAXDescriptionAttribute)
        if d.contains("分配任务") || d.lowercased().contains("assign") || d.lowercased().contains("task") {
            return true
        }
    }
    return false
}

/// 清洗并规范化侧边栏会话显示名（去换行/控制字符、压缩空白、限长 64 字符）。
func sanitizeSlotTitle(_ raw: String) -> String {
    let scalars = raw.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) ? " " : String($0) }.joined()
    let collapsed = scalars
        .components(separatedBy: .whitespacesAndNewlines)
        .filter { !$0.isEmpty }
        .joined(separator: " ")
    if collapsed.count <= 64 {
        return collapsed
    }
    return String(collapsed.prefix(64)).trimmingCharacters(in: .whitespacesAndNewlines)
}

/// 判断侧边栏 AXDescription 是否已更新为目标标题（兼容尾部状态徽标分隔符，严禁把空格当作分隔符以免误把 `[GA] app #2` 判成 `[GA] app`）。
func sidebarDescMatchesTitle(_ desc: String, expectedTitle: String) -> Bool {
    let d = desc.trimmingCharacters(in: .whitespacesAndNewlines)
    let t = expectedTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !d.isEmpty, !t.isEmpty else { return false }
    if d == t { return true }
    if d.hasPrefix(t) {
        let rest = d.dropFirst(t.count).trimmingCharacters(in: .whitespaces)
        if let first = rest.first, ",，·|\n；;".contains(first) {
            return true
        }
    }
    return false
}

/// 仅在 explicit-setup 维护策略下调用：通过侧边栏右键上下文菜单 + Rename AXSheet 精确重命名指定会话。
/// 失败时务必点击 Cancel 关闭弹窗并安全返回，绝不留下残留对话框！
func renameConversationExplicit(_ axApp: AXUIElement, convId: String, title: String) -> (ok: Bool, appliedTitle: String?, sidebarDesc: String?, warning: String?) {
    let cleanTitle = sanitizeSlotTitle(title)
    guard !cleanTitle.isEmpty else {
        return (false, nil, nil, "重命名标题不能为空")
    }
    let search = findSidebarConversationWithScroll(axApp, convId: convId)
    defer {
        if search.scrolled, let origPos = search.scrollBefore, let wEnd = getMainWindow(axApp) {
            setSidebarScrollPos(wEnd, value: origPos)
            usleep(kSidebarScrollRestoreUs)
        }
    }
    guard let item = search.item else {
        return (false, nil, nil, "未在侧边栏找到会话：\(convId)")
    }
    if sidebarDescMatchesTitle(item.desc, expectedTitle: cleanTitle) {
        return (true, cleanTitle, item.desc, nil)
    }

    // SwiftUI 上下文菜单追踪循环常令 AXShowMenu 阻塞，先设置短超时防止长时间卡顿
    AXUIElementSetMessagingTimeout(item.element, 0.5)
    _ = AXUIElementPerformAction(item.element, "AXShowMenu" as CFString)

    func findRenameMenuItem() -> (menu: AXUIElement, item: AXUIElement)? {
        let wins = axAttr(axApp, kAXWindowsAttribute) as? [AXUIElement] ?? []
        let roots: [AXUIElement] = [axApp] + wins
        for root in roots {
            if let menu = axFind(root, maxDepth: 10, pred: { el in
                guard axString(el, kAXRoleAttribute) == "AXMenu" else { return false }
                let id = axString(el, "AXIdentifier")
                return id == convId || axFind(el, maxDepth: 3, pred: {
                    let t = axString($0, kAXTitleAttribute)
                    return axString($0, kAXRoleAttribute) == "AXMenuItem" && (t == "Rename" || t == "重命名")
                }) != nil
            }) {
                if let mi = axFind(menu, maxDepth: 3, pred: { el in
                    guard axString(el, kAXRoleAttribute) == "AXMenuItem" else { return false }
                    let t = axString(el, kAXTitleAttribute).trimmingCharacters(in: .whitespacesAndNewlines)
                    let low = t.lowercased()
                    if low.contains("delete") || t.contains("删除") { return false }
                    return low == "rename" || t == "重命名" || low.contains("rename") || t.contains("重命名")
                }) {
                    return (menu, mi)
                }
            }
        }
        return nil
    }

    var foundMenu: (menu: AXUIElement, item: AXUIElement)? = nil
    _ = waitUntil(timeoutSec: 1.5, intervalMs: 60) {
        foundMenu = findRenameMenuItem()
        return foundMenu != nil
    }
    guard let renameEntry = foundMenu else {
        return (false, nil, item.desc, "未能打开侧边栏会话上下文菜单或未找到重命名菜单项")
    }

    axPress(renameEntry.item)

    func isCancelButton(_ el: AXUIElement) -> Bool {
        guard axString(el, kAXRoleAttribute) == "AXButton" else { return false }
        let id = axString(el, "AXIdentifier")
        if id == "tab_stop_Cancel" { return true }
        let t = axString(el, kAXTitleAttribute).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let d = axString(el, kAXDescriptionAttribute).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return t == "cancel" || d == "cancel" || t == "取消" || d == "取消"
    }

    func isConfirmButton(_ el: AXUIElement) -> Bool {
        guard axString(el, kAXRoleAttribute) == "AXButton" else { return false }
        if isCancelButton(el) { return false }
        let id = axString(el, "AXIdentifier")
        if id == "tab_stop_Confirm" { return true }
        let t = axString(el, kAXTitleAttribute).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let d = axString(el, kAXDescriptionAttribute).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if t.contains("delete") || d.contains("delete") || t.contains("删除") || d.contains("删除") { return false }
        let allowed: Set<String> = ["confirm", "rename", "ok", "save", "确认", "确定", "重命名", "保存"]
        return allowed.contains(t) || allowed.contains(d)
    }

    func findRenameSheet() -> (sheet: AXUIElement, textField: AXUIElement, confirmBtn: AXUIElement, cancelBtn: AXUIElement?)? {
        guard let mwNow = getMainWindow(axApp) else { return nil }
        guard let sheet = axFind(mwNow, maxDepth: 6, pred: { axString($0, kAXRoleAttribute) == "AXSheet" }) else {
            return nil
        }
        guard let tf = axFind(sheet, maxDepth: 8, pred: { axString($0, kAXRoleAttribute) == "AXTextField" }),
              let confirmBtn = axFind(sheet, maxDepth: 8, pred: { isConfirmButton($0) }) else {
            return nil
        }
        // 双重核实这是重命名 Sheet 而非其它对话框（标题或输入框描述含 rename/重命名）
        let tfDesc = axString(tf, kAXDescriptionAttribute).lowercased()
        let headingOk = axFind(sheet, maxDepth: 8, pred: { el in
            let r = axString(el, kAXRoleAttribute)
            guard r == "AXHeading" || r == "AXStaticText" else { return false }
            let txt = (axString(el, kAXDescriptionAttribute) + " " + axString(el, kAXValueAttribute) + " " + axString(el, kAXTitleAttribute)).lowercased()
            return txt.contains("rename") || txt.contains("重命名")
        }) != nil
        guard tfDesc.contains("rename") || tfDesc.contains("重命名") || headingOk else {
            return nil
        }
        let cancelBtn = axFind(sheet, maxDepth: 8, pred: { isCancelButton($0) })
        return (sheet, tf, confirmBtn, cancelBtn)
    }

    var dialog: (sheet: AXUIElement, textField: AXUIElement, confirmBtn: AXUIElement, cancelBtn: AXUIElement?)? = nil
    _ = waitUntil(timeoutSec: 2.5, intervalMs: 80) {
        dialog = findRenameSheet()
        return dialog != nil
    }
    guard let dlg = dialog else {
        // 若意外弹出了非预期 Sheet，尝试取消清理
        if let mwNow = getMainWindow(axApp),
           let anySheet = axFind(mwNow, maxDepth: 6, pred: { axString($0, kAXRoleAttribute) == "AXSheet" }),
           let cancelBtn = axFind(anySheet, maxDepth: 8, pred: { isCancelButton($0) }) {
            axPress(cancelBtn)
        }
        return (false, nil, item.desc, "点击重命名菜单后未检测到 Rename 输入弹窗")
    }

    let setErr = AXUIElementSetAttributeValue(dlg.textField, kAXValueAttribute as CFString, cleanTitle as CFTypeRef)
    usleep(120_000)
    let readBack = axString(dlg.textField, kAXValueAttribute)
    guard setErr == .success, readBack == cleanTitle else {
        if let cancelBtn = dlg.cancelBtn {
            axPress(cancelBtn)
        }
        return (false, nil, item.desc, "写入重命名文本框失败（err=\(setErr.rawValue), readBack=\(readBack)）")
    }

    axPress(dlg.confirmBtn)

    var latestDesc: String? = nil
    let updated = waitUntil(timeoutSec: 3.5, intervalMs: 100) {
        guard let mwNow = getMainWindow(axApp) else { return false }
        let sheetGone = axFind(mwNow, maxDepth: 6, pred: { axString($0, kAXRoleAttribute) == "AXSheet" }) == nil
        guard sheetGone else { return false }
        if let cur = findSidebarConversationById(mwNow, convId: convId) {
            latestDesc = cur.desc
            return sidebarDescMatchesTitle(cur.desc, expectedTitle: cleanTitle)
        }
        return false
    }
    if updated {
        return (true, cleanTitle, latestDesc, nil)
    }
    // 防御性清理：若确认按钮未关闭弹窗则按取消退出
    if let mwNow = getMainWindow(axApp),
       let stillSheet = axFind(mwNow, maxDepth: 6, pred: { axString($0, kAXRoleAttribute) == "AXSheet" }),
       let cancelBtn = axFind(stillSheet, maxDepth: 8, pred: { isCancelButton($0) }) {
        axPress(cancelBtn)
    }
    return (false, nil, latestDesc ?? item.desc, "提交重命名后未在 3.5s 内确认侧边栏标题刷新")
}
