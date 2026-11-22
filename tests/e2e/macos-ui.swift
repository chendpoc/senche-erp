import Cocoa
import CoreGraphics

func number(_ value: Any?) -> Double? {
    (value as? NSNumber)?.doubleValue
}

func windowBounds(pid: Int32) -> CGRect? {
    let options: CGWindowListOption = [.excludeDesktopElements]
    guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return nil }
    for item in list {
        guard number(item[kCGWindowOwnerPID as String] as Any) == Double(pid),
              let bounds = item[kCGWindowBounds as String] as? [String: Any],
              let x = number(bounds["X"]), let y = number(bounds["Y"]),
              let width = number(bounds["Width"]), let height = number(bounds["Height"]) else { continue }
        let title = item[kCGWindowName as String] as? String ?? ""
        if (title.isEmpty || title == "TDesign") && width * height > 100000 {
            return CGRect(x: x, y: y, width: width, height: height)
        }
    }
    return nil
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
    FileHandle.standardError.write("usage: WECHAT_DEVTOOLS_PID=<pid> macos-ui.swift click <xRatio> <yRatio> | type <text> | clear <text>\n".data(using: .utf8)!)
    exit(2)
}

NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
usleep(400_000)

let command = CommandLine.arguments[1]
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

FileHandle.standardError.write("invalid arguments or TDesign window is not on screen\n".data(using: .utf8)!)
exit(1)
