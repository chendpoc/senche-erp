import Cocoa
import CoreGraphics
import ApplicationServices

func number(_ value: Any?) -> Double? {
    (value as? NSNumber)?.doubleValue
}

func windowBounds(pid: Int32) -> CGRect? {
    let options: CGWindowListOption = [.excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return nil }
    let expectedTitle = ProcessInfo.processInfo.environment["WECHAT_WINDOW_TITLE"] ?? "TDesign"
    for item in list {
        guard number(item[kCGWindowOwnerPID as String] as Any) == Double(pid),
              let bounds = item[kCGWindowBounds as String] as? [String: Any],
              let x = number(bounds["X"]), let y = number(bounds["Y"]),
              let width = number(bounds["Width"]), let height = number(bounds["Height"]) else { continue }
        let title = item[kCGWindowName as String] as? String ?? ""
        if (title.isEmpty || title == expectedTitle) && width * height > 100000 {
            return CGRect(x: x, y: y, width: width, height: height)
        }
    }
    return nil
}

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func accessibleText(_ element: AXUIElement, depth: Int = 0) -> String {
    if depth > 12 { return "" }
    var parts: [String] = []
    for name in [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute] {
        if let value = attribute(element, name) as? String, !value.isEmpty { parts.append(value) }
    }
    if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
        for child in children { parts.append(accessibleText(child, depth: depth + 1)) }
    }
    return parts.joined(separator: "\n")
}

func dialogContains(pid: Int32, needle: String) -> Bool {
    let app = AXUIElementCreateApplication(pid)
    guard let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return false }
    for window in windows {
        let role = attribute(window, kAXRoleAttribute) as? String ?? ""
        let subrole = attribute(window, kAXSubroleAttribute) as? String ?? ""
        let isDialog = role == kAXSheetRole || role == "AXDialog" || role == "AXAlert" || subrole.localizedCaseInsensitiveContains("dialog")
        if isDialog && accessibleText(window).localizedCaseInsensitiveContains(needle) { return true }
        if let children = attribute(window, kAXChildrenAttribute) as? [AXUIElement] {
            for child in children {
                let childRole = attribute(child, kAXRoleAttribute) as? String ?? ""
                let childSubrole = attribute(child, kAXSubroleAttribute) as? String ?? ""
                if (childRole == kAXSheetRole || childRole == "AXDialog" || childRole == "AXAlert" || childSubrole.localizedCaseInsensitiveContains("dialog")) && accessibleText(child).localizedCaseInsensitiveContains(needle) {
                    return true
                }
            }
        }
    }
    return false
}

func postClick(_ point: CGPoint) {
    let source = CGEventSource(stateID: .hidSystemState)
    let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)
    let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)
    down?.post(tap: .cghidEventTap)
    usleep(50_000)
    up?.post(tap: .cghidEventTap)
}

func postKey(_ keyCode: CGKeyCode, command: Bool = false) {
    let source = CGEventSource(stateID: .hidSystemState)
    let down = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true)
    let up = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false)
    if command {
        down?.flags = .maskCommand
        up?.flags = .maskCommand
    }
    down?.post(tap: .cghidEventTap)
    usleep(30_000)
    up?.post(tap: .cghidEventTap)
}

guard CommandLine.arguments.count >= 2,
      let pidString = ProcessInfo.processInfo.environment["WECHAT_DEVTOOLS_PID"],
      let pid = Int32(pidString) else {
    FileHandle.standardError.write("usage: WECHAT_DEVTOOLS_PID=<pid> macos-ui.swift assert-dialog <text> | click <xRatio> <yRatio> | type <text> | clear <text>\n".data(using: .utf8)!)
    exit(2)
}

NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
usleep(400_000)

let command = CommandLine.arguments[1]
if command == "assert-dialog", CommandLine.arguments.count == 3 {
    let needle = CommandLine.arguments[2]
    guard dialogContains(pid: pid, needle: needle) else {
        FileHandle.standardError.write("dialog not found or accessibility permission missing: \(needle)\n".data(using: .utf8)!)
        exit(1)
    }
    print("dialog verified: \(needle)")
    exit(0)
}

if command == "click", CommandLine.arguments.count == 4,
   let xRatio = Double(CommandLine.arguments[2]), let yRatio = Double(CommandLine.arguments[3]),
   let bounds = windowBounds(pid: pid) {
    postClick(CGPoint(x: bounds.minX + bounds.width * xRatio, y: bounds.minY + bounds.height * yRatio))
    print("clicked \(xRatio) \(yRatio)")
    exit(0)
}

if (command == "type" || command == "clear"), CommandLine.arguments.count == 3 {
    if command == "clear" {
        postKey(0, command: true)
        postKey(51)
    }
    for unit in CommandLine.arguments[2].utf16 {
        var code = unit
        let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: 0, keyDown: true)
        event?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &code)
        event?.post(tap: .cghidEventTap)
        usleep(2_000)
    }
    print("text entered")
    exit(0)
}

FileHandle.standardError.write("invalid arguments or WeChat DevTools window is not on screen\n".data(using: .utf8)!)
exit(1)
