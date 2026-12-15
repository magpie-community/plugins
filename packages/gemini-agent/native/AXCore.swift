import Cocoa
import ApplicationServices
import Foundation

// MARK: - Structured AX Access (Never silently swallow AXError)

enum AXReadResult<T> {
    case value(T)
    case missing
    case failure(AXError)
}

func axReadAttr(_ el: AXUIElement, _ name: String) -> AXReadResult<AnyObject> {
    var val: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, name as CFString, &val)
    if err == .success {
        if let v = val {
            return .value(v)
        }
        return .missing
    }
    // 仅明确无值 (kAXErrorNoValue) 视为 .missing；attributeUnsupported 等一律视为 .failure，防止误当空草稿！
    if err == .noValue {
        return .missing
    }
    return .failure(err)
}

func axReadString(_ el: AXUIElement, _ name: String) -> AXReadResult<String> {
    switch axReadAttr(el, name) {
    case .value(let obj):
        if let s = obj as? String {
            return .value(s)
        }
        // 类型不匹配不能悄然吞成 missing，必须暴露为 failure
        return .failure(.failure)
    case .missing:
        return .missing
    case .failure(let err):
        return .failure(err)
    }
}

func axAttr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    if case .value(let obj) = axReadAttr(el, name) { return obj }
    return nil
}

func axString(_ el: AXUIElement, _ name: String) -> String {
    if case .value(let s) = axReadString(el, name) { return s }
    return ""
}

func axBool(_ el: AXUIElement, _ name: String) -> Bool? {
    guard let obj = axAttr(el, name) else { return nil }
    if let b = obj as? Bool { return b }
    if let n = obj as? NSNumber { return n.boolValue }
    return nil
}

func axDouble(_ el: AXUIElement, _ name: String) -> Double? {
    guard let obj = axAttr(el, name) else { return nil }
    if let n = obj as? NSNumber { return n.doubleValue }
    if let d = obj as? Double { return d }
    if let s = obj as? String, let d = Double(s) { return d }
    return nil
}

func axAsElement(_ obj: AnyObject) -> AXUIElement? {
    guard CFGetTypeID(obj) == AXUIElementGetTypeID() else { return nil }
    return unsafeBitCast(obj, to: AXUIElement.self)
}

func axElementAttr(_ el: AXUIElement, _ name: String) -> AXUIElement? {
    guard let obj = axAttr(el, name) else { return nil }
    return axAsElement(obj)
}

func axParent(_ el: AXUIElement) -> AXUIElement? {
    return axElementAttr(el, kAXParentAttribute)
}

func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    guard let arr = axAttr(el, kAXChildrenAttribute) as? [AnyObject] else { return [] }
    return arr.compactMap { axAsElement($0) }
}

func axFrame(_ el: AXUIElement) -> CGRect? {
    var pt = CGPoint.zero
    var sz = CGSize.zero
    guard let pObj = axAttr(el, kAXPositionAttribute),
          let sObj = axAttr(el, kAXSizeAttribute),
          CFGetTypeID(pObj) == AXValueGetTypeID(),
          CFGetTypeID(sObj) == AXValueGetTypeID() else { return nil }
    let pVal = unsafeBitCast(pObj, to: AXValue.self)
    let sVal = unsafeBitCast(sObj, to: AXValue.self)
    guard AXValueGetValue(pVal, .cgPoint, &pt),
          AXValueGetValue(sVal, .cgSize, &sz) else { return nil }
    return CGRect(origin: pt, size: sz)
}

enum AXStrictSearchResult {
    case found(AXUIElement)
    case notFound
    case uncertain(AXError)
}

enum AXStrictMatch {
    case matched(Bool)
    case uncertain(AXError)
}

/// 严格三态递归搜索：任一层子节点读取遇 AXError（除 .noValue / .attributeUnsupported）或返回畸形非数组类型均立即上报 .uncertain，绝不折叠为空子树！
func axFindStrict(_ el: AXUIElement, maxDepth: Int = 22, depth: Int = 0, pred: (AXUIElement) -> Bool) -> AXStrictSearchResult {
    return axFindStrictChecked(el, maxDepth: maxDepth, depth: depth) { node in
        .matched(pred(node))
    }
}

/// 严格三态递归搜索（支持谓词主动上报 AXError，绝不吞掉子组件属性读取失败）。
func axFindStrictChecked(_ el: AXUIElement, maxDepth: Int = 22, depth: Int = 0, pred: (AXUIElement) -> AXStrictMatch) -> AXStrictSearchResult {
    switch pred(el) {
    case .matched(true):
        return .found(el)
    case .matched(false):
        break
    case .uncertain(let e):
        return .uncertain(e)
    }
    if depth >= maxDepth { return .notFound }
    var raw: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &raw)
    if err != .success {
        if err == .noValue || err == .attributeUnsupported {
            return .notFound
        }
        return .uncertain(err)
    }
    guard let rawVal = raw else {
        return .notFound
    }
    guard let arr = rawVal as? [AnyObject] else {
        return .uncertain(.illegalArgument)
    }
    let children = arr.compactMap { axAsElement($0) }
    var sawUncertain: AXError? = (children.count != arr.count) ? .illegalArgument : nil
    for c in children {
        switch axFindStrictChecked(c, maxDepth: maxDepth, depth: depth + 1, pred: pred) {
        case .found(let hit):
            return .found(hit)
        case .notFound:
            break
        case .uncertain(let e):
            if sawUncertain == nil { sawUncertain = e }
        }
    }
    if let e = sawUncertain {
        return .uncertain(e)
    }
    return .notFound
}

enum AXStrictCollectResult {
    case ok([AXUIElement])
    case uncertain(AXError)
}

/// 严格三态全量收集：任一层子节点/谓词读取遇 AXError 或混合畸形数组，均上报 .uncertain，绝不静默遗漏元素！
func axFindAllStrictChecked(
    _ el: AXUIElement,
    maxDepth: Int = 22,
    depth: Int = 0,
    pred: (AXUIElement) -> AXStrictMatch
) -> AXStrictCollectResult {
    var collected: [AXUIElement] = []
    switch pred(el) {
    case .matched(true):
        collected.append(el)
    case .matched(false):
        break
    case .uncertain(let e):
        return .uncertain(e)
    }
    if depth >= maxDepth {
        return .ok(collected)
    }
    var raw: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &raw)
    if err != .success {
        if err == .noValue || err == .attributeUnsupported {
            return .ok(collected)
        }
        return .uncertain(err)
    }
    guard let rawVal = raw else {
        return .ok(collected)
    }
    guard let arr = rawVal as? [AnyObject] else {
        return .uncertain(.illegalArgument)
    }
    let children = arr.compactMap { axAsElement($0) }
    if children.count != arr.count {
        return .uncertain(.illegalArgument)
    }
    for c in children {
        switch axFindAllStrictChecked(c, maxDepth: maxDepth, depth: depth + 1, pred: pred) {
        case .ok(let sub):
            collected.append(contentsOf: sub)
        case .uncertain(let e):
            return .uncertain(e)
        }
    }
    return .ok(collected)
}

func axFind(_ el: AXUIElement, maxDepth: Int = 22, depth: Int = 0, pred: (AXUIElement) -> Bool) -> AXUIElement? {
    if pred(el) { return el }
    if depth >= maxDepth { return nil }
    for c in axChildren(el) {
        if let f = axFind(c, maxDepth: maxDepth, depth: depth + 1, pred: pred) {
            return f
        }
    }
    return nil
}

func axFindAll(_ el: AXUIElement, maxDepth: Int = 22, depth: Int = 0, pred: (AXUIElement) -> Bool, out: inout [AXUIElement]) {
    if pred(el) { out.append(el) }
    if depth >= maxDepth { return }
    for c in axChildren(el) {
        axFindAll(c, maxDepth: maxDepth, depth: depth + 1, pred: pred, out: &out)
    }
}

@discardableResult
func axPress(_ el: AXUIElement) -> AXError {
    AXUIElementSetMessagingTimeout(el, 3.0)
    return AXUIElementPerformAction(el, kAXPressAction as CFString)
}

@discardableResult
func axCancel(_ el: AXUIElement) -> AXError {
    AXUIElementSetMessagingTimeout(el, 3.0)
    return AXUIElementPerformAction(el, kAXCancelAction as CFString)
}

func waitUntil(timeoutSec: Double, intervalMs: UInt32 = 80, _ cond: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(timeoutSec)
    while Date() < deadline {
        if cond() { return true }
        usleep(intervalMs * 1000)
    }
    return cond()
}

func runProcessSilent(_ path: String, _ args: [String]) -> Int32 {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do {
        try p.run()
        p.waitUntilExit()
        return p.terminationStatus
    } catch {
        return -1
    }
}
