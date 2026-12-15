import Foundation

// MARK: - Path Normalization

func canonicalPath(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s == "~" {
        s = NSHomeDirectory()
    } else if s.hasPrefix("~/") {
        s = NSHomeDirectory() + String(s.dropFirst(1))
    }
    if let resolved = realpath(s, nil) {
        defer { free(resolved) }
        return String(cString: resolved)
    }
    return URL(fileURLWithPath: s).standardizedFileURL.resolvingSymlinksInPath().path
}

func isAllowedMountRoot(_ path: String) -> Bool {
    if path == "/" || path == "/Users" || path == "/Volumes" || path == "/tmp" || path == "/private/tmp" {
        return false
    }
    return path.hasPrefix("/")
}

func isPath(_ targetCanonical: String, under rootCanonical: String) -> Bool {
    guard isAllowedMountRoot(rootCanonical) else { return false }
    if targetCanonical == rootCanonical { return true }
    let prefix = rootCanonical.hasSuffix("/") ? rootCanonical : (rootCanonical + "/")
    return targetCanonical.hasPrefix(prefix)
}

func plistPath() -> String {
    if let custom = ProcessInfo.processInfo.environment["GEMINI_AGENT_PLIST"], !custom.isEmpty {
        return canonicalPath(custom)
    }
    return NSHomeDirectory() + "/" + kDefaultPlistRelPath
}

func accountConfigPath() -> String? {
    if let custom = ProcessInfo.processInfo.environment["GEMINI_AGENT_ACCOUNT_CONFIG"] {
        let trimmed = custom.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : canonicalPath(trimmed)
    }
    if let customPlist = ProcessInfo.processInfo.environment["GEMINI_AGENT_PLIST"],
       !customPlist.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return nil
    }
    return NSHomeDirectory() + "/" + kDefaultAccountConfigRelPath
}

// MARK: - Strict Protobuf Field 4 Parser (argo.auth.AccountManagerConfig.active_user_alias)

func readProtobufVarint(_ bytes: [UInt8], offset: inout Int) -> UInt64? {
    var result: UInt64 = 0
    var shift: UInt64 = 0
    while offset < bytes.count {
        let byte = bytes[offset]
        offset += 1
        if shift == 63 && byte > 1 { return nil }
        result |= UInt64(byte & 0x7F) << shift
        if (byte & 0x80) == 0 { return result }
        shift += 7
        if shift > 63 { return nil }
    }
    return nil
}

func parseActiveUserAliasFromAccountConfigData(_ data: Data) -> String? {
    let bytes = [UInt8](data)
    var offset = 0
    var activeAlias: String? = nil

    while offset < bytes.count {
        guard let tag = readProtobufVarint(bytes, offset: &offset) else { return nil }
        let fieldNumber = tag >> 3
        let wireType = tag & 0x7
        guard fieldNumber > 0 else { return nil }

        switch wireType {
        case 0:
            guard readProtobufVarint(bytes, offset: &offset) != nil else { return nil }
        case 1:
            guard bytes.count - offset >= 8 else { return nil }
            offset += 8
        case 2:
            guard let lenU64 = readProtobufVarint(bytes, offset: &offset),
                  lenU64 <= UInt64(bytes.count - offset) else { return nil }
            let len = Int(lenU64)
            let start = offset
            offset += len
            if fieldNumber == 4 {
                if len == 0 {
                    activeAlias = nil
                } else {
                    guard let raw = String(bytes: bytes[start..<offset], encoding: .utf8) else { return nil }
                    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !trimmed.isEmpty,
                          trimmed == raw,
                          trimmed.unicodeScalars.allSatisfy({ $0.value >= 0x21 && $0.value <= 0x7E }) else {
                        return nil
                    }
                    activeAlias = trimmed
                }
            }
        case 5:
            guard bytes.count - offset >= 4 else { return nil }
            offset += 4
        default:
            return nil
        }
    }
    return activeAlias
}

// MARK: - Strict Three-State Account Resolution (Never Merge Multi-Account Bookmarks)

struct AccountFolderContext {
    var state: AccountResolutionState
    var alias: String?
    var connectedFolders: [String]
    var error: String?
}

func resolveAccountAndConnectedFolders() -> AccountFolderContext {
    let path = plistPath()
    let plistDict = NSDictionary(contentsOfFile: path)

    // 1. 显式环境变量覆盖（仅测试或用户明确指定）
    var parsedAlias: String? = nil
    if let envAlias = ProcessInfo.processInfo.environment["GEMINI_AGENT_USER_ALIAS"]?.trimmingCharacters(in: .whitespacesAndNewlines),
       !envAlias.isEmpty {
        parsedAlias = envAlias
    } else if let cfgPath = accountConfigPath(),
              let data = try? Data(contentsOf: URL(fileURLWithPath: cfgPath)) {
        parsedAlias = parseActiveUserAliasFromAccountConfigData(data)
    }

    guard let dict = plistDict else {
        if let alias = parsedAlias {
            return AccountFolderContext(state: .resolved, alias: alias, connectedFolders: [], error: nil)
        }
        return AccountFolderContext(
            state: .ambiguousOrMissing,
            alias: nil,
            connectedFolders: [],
            error: "Unable to read Gemini.app preferences or active account; refusing dispatch without cross-account fallback"
        )
    }

    if let alias = parsedAlias {
        let folders = extractBookmarks(from: dict, key: alias + kConnectedFoldersSuffix)
        return AccountFolderContext(state: .resolved, alias: alias, connectedFolders: folders, error: nil)
    }

    // 解析不到 active_user_alias 时：绝不合并多账号！仅当 plist 中明确只有唯一一个账号键时才进入 single_account_verified
    let allKeys = (dict.allKeys as? [String] ?? []).sorted()
    let aliasKeys = allKeys.filter { key in
        key.count > kConnectedFoldersSuffix.count && key.hasSuffix(kConnectedFoldersSuffix) && (dict[key] as? [String: Data] != nil)
    }
    if aliasKeys.count == 1, let soleKey = aliasKeys.first {
        let inferredAlias = String(soleKey.dropLast(kConnectedFoldersSuffix.count))
        let folders = extractBookmarks(from: dict, key: soleKey)
        return AccountFolderContext(
            state: .singleAccountVerified,
            alias: inferredAlias,
            connectedFolders: folders,
            error: nil
        )
    }
    if aliasKeys.isEmpty, dict["connected_folders_bookmarks"] as? [String: Data] != nil {
        let folders = extractBookmarks(from: dict, key: "connected_folders_bookmarks")
        return AccountFolderContext(
            state: .singleAccountVerified,
            alias: "default",
            connectedFolders: folders,
            error: nil
        )
    }
    // 存在多账号或无书签配置 -> 拒绝猜测
    return AccountFolderContext(
        state: .ambiguousOrMissing,
        alias: nil,
        connectedFolders: [],
        error: "Unable to determine active Gemini.app account (\(aliasKeys.count) account bookmark domains found); refusing to merge multi-account folders"
    )
}

private func extractBookmarks(from dict: NSDictionary, key: String) -> [String] {
    var paths: Set<String> = []
    if let bms = dict[key] as? [String: Data] {
        for (_, data) in bms {
            var isStale = false
            if let url = try? URL(
                resolvingBookmarkData: data,
                options: [.withoutUI, .withoutMounting],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            ), !isStale {
                let p = canonicalPath(url.path)
                if isAllowedMountRoot(p) {
                    paths.insert(p)
                }
            }
        }
    }
    // 仅在测试显式指定 GEMINI_AGENT_PLIST 时允许读取 test_connected_folders 夹具
    if ProcessInfo.processInfo.environment["GEMINI_AGENT_PLIST"] != nil,
       let testArr = dict["test_connected_folders"] as? [String] {
        for raw in testArr {
            let p = canonicalPath(raw)
            if isAllowedMountRoot(p) {
                paths.insert(p)
            }
        }
    }
    return paths.sorted()
}

func findBestConnectedRoot(targetCanonical: String, roots: [String]) -> String? {
    var best: String? = nil
    for raw in roots {
        let r = canonicalPath(raw)
        guard isPath(targetCanonical, under: r) else { continue }
        if best == nil || r.count > best!.count {
            best = r
        }
    }
    return best
}
