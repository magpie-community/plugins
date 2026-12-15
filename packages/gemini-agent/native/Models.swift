import Foundation

// MARK: - Unified Exit Codes (aligned with gemini_agent/models.py)
enum HelperExitCode: Int {
    case ok = 0
    case internalError = 1
    case invalidArgs = 2
    case missingAccessibility = 10
    case appUnavailable = 11
    case strictBackgroundBlocked = 12
    case unmountedOrNoSlot = 13
    case sendFailed = 14
    case submissionUnknown = 16
    case waitingApproval = 17
    case slotUnhealthy = 18
    case conversationLost = 19
    case accountAmbiguous = 20
}

enum RunPolicy: String, Codable {
    case strictBackground = "strict-background"
    case explicitSetup = "explicit-setup"
}

enum AccountResolutionState: String, Codable {
    case resolved = "resolved"
    case singleAccountVerified = "single_account_verified"
    case ambiguousOrMissing = "ambiguous_or_missing"
}

enum ConversationBadge: String, Codable {
    case unread = "unread"
    case inProgress = "inProgress"
    case pendingSend = "pendingSend"
    case needsAttention = "needsAttention"
    case failed = "failed"
    case none = "none"
    case unknown = "unknown"
}

struct JSONResult: Codable {
    var ok: Bool
    var code: Int
    var policy: String?
    var message: String?
    var error: String?
    var ax_error_code: Int32?

    var trusted: Bool?
    var host_app: String?
    var gemini_installed: Bool?
    var gemini_running: Bool?
    var main_window_available: Bool?
    var sidebar_visible: Bool?

    var account_state: String?
    var active_user_alias: String?
    var connected_folders: [String]?
    var folder_mode: String?
    var mount_dir: String?
    var target_dir: String?

    var conv_id: String?
    var candidate_conv_ids: [String]?
    var conv_found: Bool?
    var conv_selected: Bool?
    var badge: String?
    var in_progress: Bool?
    var pending_send: Bool?
    var needs_attention: Bool?
    var failed_badge: Bool?
    var has_stop_button: Bool?
    var stop_button_state: String? // present | absent | uncertain | unprobed
    var account_verified: Bool?
    var sidebar_desc: String?
    var display_name: String?
    var renamed: Bool?
    var rename_warning: String?

    var submission_state: String? // confirmed | pending_send | submission_unknown | failed
    var draft_protected: Bool?
    var draft_len: Int?
    var stopped: Bool?

    var waiting_tool_name: String?
    var tool_allowed: String?
    var backup_skipped: Bool?

    var desktop_restored: Bool?
    var restore_steps: [String]?
    var elapsed_ms: Double?
}

func emitAndExit(_ res: JSONResult) -> Never {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.withoutEscapingSlashes]
    if let data = try? encoder.encode(res), let s = String(data: data, encoding: .utf8) {
        print(s)
    } else {
        print("{\"ok\":\(res.ok),\"code\":\(res.code)}")
    }
    fflush(stdout)
    exit(Int32(res.code))
}

let kGeminiBundleID = "com.google.GeminiMacOS"
let kGeminiAppPath = "/Applications/Gemini.app"
let kDefaultPlistRelPath = "Library/Preferences/com.google.GeminiMacOS.plist"
let kDefaultAccountConfigRelPath = "Library/Application Support/com.google.GeminiMacOS/account_config"
let kConnectedFoldersSuffix = "_connected_folders_bookmarks"
