import Cocoa
import ApplicationServices
import Foundation

// MARK: - Strict Tool Approval Policy (Default Manual; Allow-Once Only for Whitelisted Tools)

/// 解析工具确认卡片标题，提取工具名称。
func extractToolConfirmationName(_ text: String) -> String? {
    let patterns = [
        #"^要运行\s*[“「『"]([^”」』"\r\n]+)[”」』"]\s*吗\s*[?？]$"#,
        #"^(?:Do you want to run|Run)\s+[“"]([^”"\r\n]+)[”"]\s*[?？]$"#,
    ]
    let title = text.trimmingCharacters(in: .whitespacesAndNewlines)
    for pattern in patterns {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: title, range: NSRange(title.startIndex..., in: title)),
              let range = Range(match.range(at: 1), in: title) else { continue }
        return String(title[range])
    }
    return nil
}

/// 剥离按钮 AXIdentifier 固定技术前缀 `tab_stop_`，避免技术前缀中的 `stop` 干扰语义分词。
private func stripTechnicalButtonIdPrefix(_ id: String) -> String {
    let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.lowercased().hasPrefix("tab_stop_") {
        return String(trimmed.dropFirst("tab_stop_".count))
    }
    return trimmed
}

/// 检查字符串是否含永久/会话级放行禁用词（明确排斥“始终允许 / 允许整个会话 / Always allow / Allow all”）。
private func containsForbiddenAllowScope(id: String, title: String, desc: String) -> Bool {
    let cleanId = stripTechnicalButtonIdPrefix(id)
    let combined = "\(cleanId) \(title) \(desc)".lowercased()
    let forbiddenWords: Set<String> = [
        "always",
        "session",
        "remember",
        "forever",
        "all",
    ]
    let tokens = Set(combined.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty })
    if !tokens.isDisjoint(with: forbiddenWords) {
        return true
    }
    let forbiddenSubstrings = [
        "始终",
        "总是",
        "永久",
        "整个会话",
        "本会话",
        "记住",
        "不再询问",
        "全部",
        "所有",
    ]
    return forbiddenSubstrings.contains(where: { combined.contains($0) })
}

/// 显式携带“仅允许一次 / Allow once”语义的一次性按钮判断（前置否定词与永久范围双重门禁）。
func isExplicitAllowOnceButton(id: String, title: String, desc: String) -> Bool {
    if containsNegativeAllowDirective(id: id, title: title, desc: desc) {
        return false
    }
    if containsForbiddenAllowScope(id: id, title: title, desc: desc) {
        return false
    }
    let idTrim = id.trimmingCharacters(in: .whitespacesAndNewlines)
    if idTrim == "tab_stop_允许一次" || idTrim.lowercased() == "tab_stop_allow_once" {
        return true
    }
    for candidate in [title, desc] {
        let t = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
        let tl = t.lowercased()
        if t == "允许一次" || t == "仅允许一次" || tl == "allow once" {
            return true
        }
    }
    return false
}

/// 裸“允许 / Allow”候选按钮（前置否定词与永久范围双重门禁；仅当同卡内存在肯定型“始终/会话允许”对照时才确认为一次性按钮）。
func isBareAllowCandidateButton(id: String, title: String, desc: String) -> Bool {
    if containsNegativeAllowDirective(id: id, title: title, desc: desc) {
        return false
    }
    if containsForbiddenAllowScope(id: id, title: title, desc: desc) {
        return false
    }
    let idTrim = id.trimmingCharacters(in: .whitespacesAndNewlines)
    if idTrim == "tab_stop_允许" || idTrim.lowercased() == "tab_stop_allow" {
        return true
    }
    for candidate in [title, desc] {
        let t = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
        let tl = t.lowercased()
        if t == "允许" || tl == "allow" {
            return true
        }
    }
    return false
}

/// 判断按钮文案/标识是否包含否定或拒绝语义（如 Don't allow all / Deny all / Never allow / 不允许 / 拒绝）。
/// 注意：先剥离 `tab_stop_` 技术前缀且不把通用技术词 `stop` 当否定词，防止误杀合法的 `tab_stop_always_allow` / `tab_stop_始终允许`！
private func containsNegativeAllowDirective(id: String, title: String, desc: String) -> Bool {
    let cleanId = stripTechnicalButtonIdPrefix(id)
    let combined = "\(cleanId) \(title) \(desc)".lowercased()
    let enNegSubstrings = [
        "don't",
        "do not",
        "dont",
        "won't",
        "cannot",
        "can't",
    ]
    if enNegSubstrings.contains(where: { combined.contains($0) }) {
        return true
    }
    let enNegWords: Set<String> = [
        "not",
        "never",
        "deny",
        "decline",
        "reject",
        "cancel",
        "block",
        "disable",
        "refuse",
        "forbid",
        "no",
    ]
    let tokens = Set(combined.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty })
    if !tokens.isDisjoint(with: enNegWords) {
        return true
    }
    let zhNegSubstrings = [
        "不",
        "否",
        "拒绝",
        "取消",
        "禁止",
        "阻止",
        "勿",
        "别",
    ]
    return zhNegSubstrings.contains(where: { combined.contains($0) })
}

/// 严格识别确认卡内的「肯定型永久/会话级允许」对照按钮（仅接受显式肯定文案/标识，彻底排斥 Don't allow all / Deny all 等否定选项）。
func isPermanentOrSessionAllowButton(id: String, title: String, desc: String) -> Bool {
    if containsNegativeAllowDirective(id: id, title: title, desc: desc) {
        return false
    }
    let idTrim = id.trimmingCharacters(in: .whitespacesAndNewlines)
    let idLow = idTrim.lowercased()
    let exactPermanentIds: Set<String> = [
        "tab_stop_始终允许",
        "tab_stop_允许整个会话",
        "tab_stop_本会话始终允许",
        "tab_stop_always_allow",
        "tab_stop_allow_always",
        "tab_stop_allow_session",
        "tab_stop_allow_for_session",
        "tab_stop_allow_all",
    ]
    if exactPermanentIds.contains(idTrim) || exactPermanentIds.contains(idLow) {
        return true
    }

    let enPatterns = [
        #"^always\s+allow(?:\s+[a-z0-9 _-]{1,32})?$"#,
        #"^allow\s+(?:always|all|for\s+(?:this\s+)?session|in\s+(?:this\s+)?session)(?:\s+[a-z0-9 _-]{1,32})?$"#,
    ]
    let zhPatterns = [
        #"^(?:始终|总是|永久)允许.{0,16}$"#,
        #"^(?:本会话|整个会话|本次会话|当前会话)(?:内|中)?(?:始终|全部)?允许.{0,12}$"#,
        #"^允许(?:整个会话|本会话|本次会话|全部|所有).{0,12}$"#,
    ]

    for raw in [title, desc] {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { continue }
        let tl = t.lowercased()
        for pat in enPatterns {
            if let rx = try? NSRegularExpression(pattern: pat, options: []),
               rx.firstMatch(in: tl, range: NSRange(tl.startIndex..., in: tl)) != nil {
                return true
            }
        }
        for pat in zhPatterns {
            if let rx = try? NSRegularExpression(pattern: pat, options: []),
               rx.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) != nil {
                return true
            }
        }
    }
    return false
}

/// 严格读取按钮三属性：遇到真实 AXError（除 .noValue / .attributeUnsupported 外）立即返回 nil，绝不把错误吞成空串！
func readButtonAttributesStrict(_ el: AXUIElement) -> (id: String, title: String, desc: String)? {
    func readOpt(_ attr: String) -> String? {
        switch axReadString(el, attr) {
        case .value(let s):
            return s
        case .missing:
            return ""
        case .failure(let err):
            if err == .attributeUnsupported {
                return ""
            }
            return nil
        }
    }
    guard let id = readOpt("AXIdentifier"),
          let title = readOpt(kAXTitleAttribute),
          let desc = readOpt(kAXDescriptionAttribute) else {
        return nil
    }
    return (id, title, desc)
}

/// 基于确认卡上下文选择唯一安全的一次性允许按钮：
/// 1. 任一按钮属性读失败立即回落人工审批，绝不忽略不可读文案（防止隐藏的 Always/All 描述被漏掉）；
/// 2. 优先要求显式“仅允许一次 / Allow once”；
/// 3. 若 UI 使用裸“允许 / Allow”（如 macOS Gemini.app v1.153 的 tab_stop_允许），则同卡内必须同时存在明确的肯定型“始终/会话允许”对照按钮。
func selectAllowOnceButtonInCard(_ enabledButtons: [AXUIElement]) -> (button: AXUIElement?, error: String?) {
    var explicitHits: [AXUIElement] = []
    var bareHits: [AXUIElement] = []
    var hasPermanentSibling = false

    for el in enabledButtons {
        guard let attrs = readButtonAttributesStrict(el) else {
            return (nil, "确认卡内存在属性不可读的按钮（AXError），无法确认放行范围，已回落人工审批")
        }
        if isExplicitAllowOnceButton(id: attrs.id, title: attrs.title, desc: attrs.desc) {
            explicitHits.append(el)
        } else if isBareAllowCandidateButton(id: attrs.id, title: attrs.title, desc: attrs.desc) {
            bareHits.append(el)
        } else if isPermanentOrSessionAllowButton(id: attrs.id, title: attrs.title, desc: attrs.desc) {
            hasPermanentSibling = true
        }
    }

    if explicitHits.count > 1 || (explicitHits.count + bareHits.count) > 1 {
        return (nil, "确认卡匹配到多个允许按钮，拒绝盲点")
    }
    if let ex = explicitHits.first {
        return (ex, nil)
    }
    if let bare = bareHits.first {
        if hasPermanentSibling {
            return (bare, nil)
        }
        return (nil, "确认卡仅见裸「允许/Allow」且缺少明确肯定型「始终/本会话允许」对照选项，语义未确认为一次性放行，拒绝盲点")
    }
    return (nil, nil)
}

/// 纯函数等价入口（供 self-test 验证卡片上下文规则）：传入按钮三元组列表，返回选中的索引或 nil。
func pickAllowOnceButtonIndexForTest(_ specs: [(id: String, title: String, desc: String)]) -> Int? {
    var explicitIdx: [Int] = []
    var bareIdx: [Int] = []
    var hasPermSibling = false
    for (idx, sp) in specs.enumerated() {
        if isExplicitAllowOnceButton(id: sp.id, title: sp.title, desc: sp.desc) {
            explicitIdx.append(idx)
        } else if isBareAllowCandidateButton(id: sp.id, title: sp.title, desc: sp.desc) {
            bareIdx.append(idx)
        } else if isPermanentOrSessionAllowButton(id: sp.id, title: sp.title, desc: sp.desc) {
            hasPermSibling = true
        }
    }
    if explicitIdx.count + bareIdx.count > 1 { return nil }
    if let e = explicitIdx.first { return e }
    if let b = bareIdx.first, hasPermSibling { return b }
    return nil
}

/// 兼容保留单按钮严格检测函数名（仅限显式一次性标识/文案）。
func isAllowOnceButtonStrict(id: String, title: String, desc: String) -> Bool {
    return isExplicitAllowOnceButton(id: id, title: title, desc: desc)
}

struct ToolConfirmInspection {
    var detectedToolName: String?
    var approvedToolName: String?
    var error: String?
    var accountDrift: Bool = false
}

/// 在真正执行 axPress 自动确认前的最后一步现场校验项目目录 dev:ino（lstat 拒绝符号链接），彻底消除 TOCTOU！
func verifyProjectDevInoStrict(projectDir: String, expectedDevIno: String) -> Bool {
    guard !projectDir.isEmpty, !expectedDevIno.isEmpty else { return false }
    var st = stat()
    guard lstat(projectDir, &st) == 0 else { return false }
    guard (st.st_mode & S_IFMT) == S_IFDIR else { return false }
    let actual = "\(st.st_dev):\(st.st_ino)"
    return actual == expectedDevIno
}

/// 检查当前已选中的会话中是否存在工具确认卡片：
/// - 若 allowedTools 为空（默认 manual 模式），严格只读上报 detectedToolName，绝不点击任何按钮；
/// - 仅当检测到唯一标题、命中白名单、找到唯一「允许一次」按钮，且点击前现场 dev:ino 校验通过时才点击！
func inspectOrApproveToolConfirmation(
    _ window: AXUIElement,
    allowedTools: Set<String>,
    projectDir: String = "",
    expectedDevIno: String = "",
    prePressGuard: (() -> (error: String, isAccountDrift: Bool)?)? = nil
) -> ToolConfirmInspection {
    // 第 1 步：严格定位唯一正文内容容器（正文定位遇 AXError 一律回落人工审批，绝不退回全窗盲点）
    let contentContainer: AXUIElement?
    switch findContentContainerStrict(window) {
    case .found(let c):
        contentContainer = c
    case .uncertain(let err):
        return ToolConfirmInspection(
            detectedToolName: nil,
            approvedToolName: nil,
            error: "定位会话正文内容容器遇 AXError(\(err.rawValue))，已回落人工审批"
        )
    case .notFound:
        contentContainer = nil
    }

    // 默认只读 manual 模式若未找到 SplitGroup 容器，可降级只读探测标题以便展示等待审批的工具名（绝不点击）
    guard let content = contentContainer else {
        var fallbackTitles: [AXUIElement] = []
        axFindAll(window, maxDepth: 18, pred: { el in
            let role = axString(el, kAXRoleAttribute)
            guard role == "AXStaticText" || role == "AXHeading" else { return false }
            return [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].contains {
                extractToolConfirmationName(axString(el, $0)) != nil
            }
        }, out: &fallbackTitles)
        let detName = (fallbackTitles.count == 1 ? fallbackTitles.first : nil).flatMap { el in
            [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute].compactMap {
                extractToolConfirmationName(axString(el, $0))
            }.first
        }
        if allowedTools.isEmpty || detName == nil || !allowedTools.contains(detName!) {
            return ToolConfirmInspection(detectedToolName: detName, approvedToolName: nil, error: nil)
        }
        return ToolConfirmInspection(
            detectedToolName: detName,
            approvedToolName: nil,
            error: "未能唯一定位会话正文内容容器，卡片归属不确定，已拒绝自动批准"
        )
    }

    // 第 2 步：在已核验正文容器内严格全量扫描工具确认标题，任一子树或属性读取失败均立即中止，绝不因不完整扫描误点另一分支！
    let titleCollectRes = axFindAllStrictChecked(content, maxDepth: 14, pred: { el in
        let role: String
        switch axReadString(el, kAXRoleAttribute) {
        case .value(let rv):
            role = rv
        case .missing:
            return .matched(false)
        case .failure(let err):
            return err == .attributeUnsupported ? .matched(false) : .uncertain(err)
        }
        guard role == "AXStaticText" || role == "AXHeading" else {
            return .matched(false)
        }
        var matched = false
        for attr in [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute] {
            switch axReadString(el, attr) {
            case .value(let text):
                if extractToolConfirmationName(text) != nil {
                    matched = true
                }
            case .missing:
                break
            case .failure(let err):
                if err != .attributeUnsupported {
                    return .uncertain(err)
                }
            }
        }
        return .matched(matched)
    })

    let titles: [AXUIElement]
    switch titleCollectRes {
    case .ok(let hits):
        titles = hits
    case .uncertain(let err):
        return ToolConfirmInspection(
            detectedToolName: nil,
            approvedToolName: nil,
            error: "扫描正文确认卡标题遇 AXError(\(err.rawValue))，无法保证唯一性，已回落人工审批"
        )
    }

    if titles.count > 1 {
        return ToolConfirmInspection(
            detectedToolName: nil,
            approvedToolName: nil,
            error: "正文内检测到多个工具确认卡标题（\(titles.count) 个），拒绝自动批准"
        )
    }
    guard let titleEl = titles.first else {
        return ToolConfirmInspection(detectedToolName: nil, approvedToolName: nil, error: nil)
    }

    var extractedName: String? = nil
    for attr in [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute] {
        switch axReadString(titleEl, attr) {
        case .value(let text):
            if let name = extractToolConfirmationName(text) {
                extractedName = name
                break
            }
        case .missing:
            break
        case .failure(let err):
            if err != .attributeUnsupported {
                return ToolConfirmInspection(
                    detectedToolName: nil,
                    approvedToolName: nil,
                    error: "读取确认卡标题属性遇 AXError(\(err.rawValue))，已回落人工审批"
                )
            }
        }
    }
    guard let toolName = extractedName else {
        return ToolConfirmInspection(detectedToolName: nil, approvedToolName: nil, error: nil)
    }

    // 默认人工确认模式或不在白名单：只读返回工具名，不点击
    if allowedTools.isEmpty || !allowedTools.contains(toolName) {
        return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: nil)
    }

    // 硬性防 TOCTOU 门禁：若缺少项目目录/期望 dev:ino，或现场 lstat 不匹配，立即拒绝自动点击并回落人工确认！
    guard verifyProjectDevInoStrict(projectDir: projectDir, expectedDevIno: expectedDevIno) else {
        return ToolConfirmInspection(
            detectedToolName: toolName,
            approvedToolName: nil,
            error: "点击前项目目录 dev:ino 现场核验失败（目录可能已变更或被替换），已拒绝自动批准"
        )
    }

    // 第 3 步：卡片容器归属必须严格嵌套在已核验正文容器 content 内部，绝不向上越出 content 收集外部按钮！
    var container = axParent(titleEl)
    for _ in 0..<3 {
        guard let card = container,
              !CFEqual(card, window),
              !CFEqual(card, content),
              isDescendantStrict(card, of: content) else { break }
        guard case .value(let role) = axReadString(card, kAXRoleAttribute) else {
            return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: "确认卡容器角色不可读，已回落人工审批")
        }
        if role != "AXGroup" && role != "AXSheet" { break }
        let collectRes = axFindAllStrictChecked(card, maxDepth: 3, pred: { el in
            let r: String
            switch axReadString(el, kAXRoleAttribute) {
            case .value(let rv):
                r = rv
            case .missing:
                return .matched(false)
            case .failure(let err):
                return err == .attributeUnsupported ? .matched(false) : .uncertain(err)
            }
            guard r == "AXButton" else { return .matched(false) }
            switch axReadAttr(el, kAXEnabledAttribute) {
            case .value(let obj):
                if let b = obj as? Bool { return .matched(b) }
                if let n = obj as? NSNumber { return .matched(n.boolValue) }
                return .uncertain(.failure)
            case .missing:
                return .matched(false)
            case .failure(let err):
                return err == .attributeUnsupported ? .matched(false) : .uncertain(err)
            }
        })
        let allButtons: [AXUIElement]
        switch collectRes {
        case .ok(let btns):
            allButtons = btns
        case .uncertain(let err):
            return ToolConfirmInspection(
                detectedToolName: toolName,
                approvedToolName: nil,
                error: "遍历确认卡按钮遇 AXError(\(err.rawValue))，已回落人工审批"
            )
        }
        guard allButtons.allSatisfy({ isDescendantStrict($0, of: content) }) else {
            return ToolConfirmInspection(
                detectedToolName: toolName,
                approvedToolName: nil,
                error: "确认卡按钮归属超出已核验正文容器，已回落人工审批"
            )
        }
        let pick = selectAllowOnceButtonInCard(allButtons)
        if let pickErr = pick.error {
            return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: pickErr)
        }
        if let btn = pick.button {
            // 临门一脚二次核验 dev:ino、账号/会话前置守卫，并现场重读标题工具名与按钮一次性语义（防止点击前卡片内容发生切换！）
            guard verifyProjectDevInoStrict(projectDir: projectDir, expectedDevIno: expectedDevIno) else {
                return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: "axPress 前二次 dev:ino 核验失败，已拒绝自动批准")
            }
            if let guardHit = prePressGuard?() {
                return ToolConfirmInspection(
                    detectedToolName: toolName,
                    approvedToolName: nil,
                    error: guardHit.error,
                    accountDrift: guardHit.isAccountDrift
                )
            }
            var liveToolName: String? = nil
            for attr in [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute] {
                switch axReadString(titleEl, attr) {
                case .value(let text):
                    if let n = extractToolConfirmationName(text) {
                        liveToolName = n
                        break
                    }
                case .missing:
                    break
                case .failure(let err):
                    if err != .attributeUnsupported {
                        return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: "点击前重读确认卡标题遇 AXError(\(err.rawValue))，已中止自动批准")
                    }
                }
            }
            guard liveToolName == toolName else {
                return ToolConfirmInspection(detectedToolName: liveToolName ?? toolName, approvedToolName: nil, error: "点击前确认卡工具标题已变化，已中止自动批准")
            }
            let rePick = selectAllowOnceButtonInCard(allButtons)
            guard rePick.error == nil, let reBtn = rePick.button, CFEqual(reBtn, btn) else {
                return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: rePick.error ?? "点击前允许按钮语义已变化，已中止自动批准")
            }
            let err = axPress(reBtn)
            if err == .success {
                return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: toolName, error: nil)
            }
            return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: "点击允许按钮失败（AXError \(err.rawValue)）")
        }
        // 一旦当前祖先层已包含动作按钮却未匹配到合法一次性允许按钮，立即停止继续向上爬升，绝不跨上层混入兄弟分支按钮！
        if !allButtons.isEmpty {
            break
        }
        container = axParent(card)
    }
    return ToolConfirmInspection(detectedToolName: toolName, approvedToolName: nil, error: "未在已核验正文确认卡容器内找到唯一「仅允许一次」按钮")
}

// MARK: - Explicit Setup-Only Slot Preparation (Never called in strict-background!)

struct DesktopSnapshot {
    var geminiPrevState: String
    var prevApp: NSRunningApplication?
    var prevFocused: AXUIElement?
}

func captureDesktopSnapshot(app: NSRunningApplication, mw: AXUIElement) -> DesktopSnapshot {
    let frontmost = NSWorkspace.shared.frontmostApplication
    let state: String
    if axBool(mw, kAXMinimizedAttribute) == true {
        state = "minimized"
    } else if app.isHidden {
        state = "hidden"
    } else if frontmost?.bundleIdentifier == kGeminiBundleID || frontmost?.processIdentifier == app.processIdentifier {
        state = "front"
    } else {
        state = "behind"
    }
    var prevApp: NSRunningApplication? = nil
    var prevFocused: AXUIElement? = nil
    if let fm = frontmost, fm.bundleIdentifier != kGeminiBundleID, !fm.isTerminated {
        prevApp = fm
        let prevAX = AXUIElementCreateApplication(fm.processIdentifier)
        if let f = axElementAttr(prevAX, kAXFocusedUIElementAttribute) {
            prevFocused = f
        }
    }
    return DesktopSnapshot(geminiPrevState: state, prevApp: prevApp, prevFocused: prevFocused)
}

func restoreDesktopSnapshot(_ snap: DesktopSnapshot, app: NSRunningApplication, axApp: AXUIElement) -> [String] {
    var steps: [String] = []
    if snap.geminiPrevState == "minimized", let mw = getMainWindow(axApp) {
        if AXUIElementSetAttributeValue(mw, kAXMinimizedAttribute as CFString, kCFBooleanTrue) == .success {
            steps.append("minimize_gemini")
        }
    } else if snap.geminiPrevState == "hidden" {
        if AXUIElementSetAttributeValue(axApp, kAXHiddenAttribute as CFString, kCFBooleanTrue) == .success {
            steps.append("hide_gemini")
        }
    }
    if let prev = snap.prevApp, prev.bundleIdentifier != kGeminiBundleID, !prev.isTerminated {
        if #available(macOS 14.0, *) {
            if prev.activate() { steps.append("reactivate_prev_app") }
        } else {
            if prev.activate(options: NSApplication.ActivationOptions(rawValue: 2)) { steps.append("reactivate_prev_app") }
        }
        if let foc = snap.prevFocused {
            if AXUIElementSetAttributeValue(foc, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success {
                steps.append("restore_prev_focus")
            }
        }
    }
    return steps
}

func startNewTaskExplicit(_ axApp: AXUIElement, _ mw: AXUIElement) -> Bool {
    var triggered = false
    // 若当前已处于空白新对话页（存在模式切换按钮且输入框为空），无需强求 New Chat 菜单再次生效
    if axFind(mw, maxDepth: 15, pred: { axString($0, "AXIdentifier") == "chat-input-mode-assign" }) != nil,
       let ta0 = findComposerTextArea(mw),
       case .empty = checkComposerDraftStrict(ta0) {
        triggered = true
    }
    if !triggered, let mb = axElementAttr(axApp, kAXMenuBarAttribute) {
        let titles = Set(["发起新对话", "New Chat", "New chat"])
        if let item = axFind(mb, maxDepth: 4, pred: { titles.contains(axString($0, kAXTitleAttribute)) }) {
            if axPress(item) == .success { triggered = true }
        }
    }
    if !triggered {
        if let btn = axFind(mw, maxDepth: 12, pred: { el in
            guard axString(el, kAXRoleAttribute) == "AXButton" else { return false }
            let d = axString(el, kAXDescriptionAttribute)
            return d == "发起新对话" || d == "New chat" || d == "New Chat"
        }) {
            if axPress(btn) == .success { triggered = true }
        }
    }
    if !triggered { return false }
    let ready = waitUntil(timeoutSec: 5.0, intervalMs: 80) {
        guard let w = getMainWindow(axApp) else { return false }
        return axFind(w, maxDepth: 15, pred: { axString($0, "AXIdentifier") == "chat-input-mode-assign" }) != nil
    }
    if !ready { return false }
    guard let curWin = getMainWindow(axApp) else { return false }
    if !isInTaskMode(curWin) {
        if let taskBtn = axFind(curWin, maxDepth: 15, pred: { axString($0, "AXIdentifier") == "chat-input-mode-assign" }) {
            axPress(taskBtn)
        }
        guard waitUntil(timeoutSec: 4.0, intervalMs: 80, {
            guard let w = getMainWindow(axApp) else { return false }
            return isInTaskMode(w)
        }) else { return false }
    }
    return true
}

func bindAuthorizedFolderViaMenuExplicit(
    _ axApp: AXUIElement,
    mountCanonical: String,
    hasDuplicateBasename: Bool = false
) -> (ok: Bool, error: String?) {
    guard let mw = getMainWindow(axApp) else {
        return (false, "主窗口不可用")
    }
    let mountBase = URL(fileURLWithPath: mountCanonical).lastPathComponent
    if hasExactFolderChip(
        mw,
        expectedName: mountBase,
        expectedCanonicalPath: hasDuplicateBasename ? mountCanonical : nil
    ) {
        return (true, nil)
    }
    guard let folderBtn = findFolderButton(mw) else {
        return (false, "未找到任务模式「文件夹」按钮")
    }
    let sem = DispatchSemaphore(value: 0)
    DispatchQueue.global(qos: .userInteractive).async {
        AXUIElementSetMessagingTimeout(folderBtn, 4.0)
        _ = AXUIElementPerformAction(folderBtn, kAXPressAction as CFString)
        sem.signal()
    }
    var matchedItem: AXUIElement? = nil
    var openMenu: AXUIElement? = nil
    let appeared = waitUntil(timeoutSec: 2.5, intervalMs: 25) {
        guard let w = getMainWindow(axApp) else { return false }
        var menus: [AXUIElement] = []
        axFindAll(w, maxDepth: 15, pred: { axString($0, kAXRoleAttribute) == "AXMenu" }, out: &menus)
        for m in menus {
            var items: [AXUIElement] = []
            axFindAll(m, maxDepth: 8, pred: { axString($0, kAXRoleAttribute) == "AXMenuItem" }, out: &items)
            for it in items {
                let v = axString(it, kAXValueAttribute)
                if !v.isEmpty && canonicalPath(v) == mountCanonical {
                    openMenu = m
                    matchedItem = it
                    return true
                }
            }
        }
        return false
    }
    guard appeared, let target = matchedItem else {
        if let w = getMainWindow(axApp),
           let m = axFind(w, maxDepth: 15, pred: { axString($0, kAXRoleAttribute) == "AXMenu" }) {
            axCancel(m)
        }
        _ = sem.wait(timeout: .now() + 3.0)
        return (false, "文件夹菜单中未找到已授权目录 \(mountCanonical)")
    }
    let err = axPress(target)
    if err != .success, let m = openMenu {
        axCancel(m)
    }
    _ = sem.wait(timeout: .now() + 3.0)
    guard err == .success else {
        return (false, "点选文件夹菜单项失败（AXError \(err.rawValue)）")
    }
    let confirmed = waitUntil(timeoutSec: 3.0, intervalMs: 60) {
        guard let w = getMainWindow(axApp) else { return false }
        return hasExactFolderChip(
            w,
            expectedName: mountBase,
            expectedCanonicalPath: hasDuplicateBasename ? mountCanonical : nil
        )
    }
    if !confirmed {
        return (
            false,
            hasDuplicateBasename
                ? "存在重名目录「\(mountBase)」且选择后界面未暴露精确完整路径，拒绝确认挂载"
                : "选择目录后未确认挂载标签「\(mountBase)」"
        )
    }
    return (true, nil)
}
