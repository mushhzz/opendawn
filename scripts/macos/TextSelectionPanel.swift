import AppKit

/// Native buttons are the only controls that can read or commit a selection.
/// The panel does not activate OpenDawn or displace the editor's keyboard focus.
@MainActor
private final class TextSelectionPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class SelectionPanel: NSObject, NSWindowDelegate {
    enum Page {
        case capture
        case preview(String)
        case replace(TextReview)
    }

    private let panel: NSPanel
    private let action: NSButton
    private let feedback: NSTextField
    private let width: CGFloat
    private(set) var page: Page
    private var earliestAction = ContinuousClock.now
    var onCancel: (() -> Void)?
    var onAction: (() -> Void)?

    init(_ page: Page, parent: NSWindow) {
        self.page = page
        let screen = parent.screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1000, height: 700)
        width = max(305, min(470, screen.width - 56))
        self.panel = TextSelectionPanel(
            contentRect: NSRect(x: 0, y: 0, width: width, height: 220),
            styleMask: [.titled, .closable, .nonactivatingPanel, .utilityWindow],
            backing: .buffered, defer: false)
        self.action = NSButton(title: "", target: nil, action: nil)
        self.feedback = NSTextField(wrappingLabelWithString: "")
        super.init()
        panel.title = "OpenDawn · TextEdit"
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isReleasedWhenClosed = false
        panel.isRestorable = false
        panel.level = .floating
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient]
        panel.delegate = self
        action.target = self
        action.action = #selector(advance)
        action.bezelStyle = .rounded
        action.controlSize = .large
        // No default action or Return shortcut, especially for replacement.
        action.keyEquivalent = ""
        feedback.font = .systemFont(ofSize: 12)
        feedback.widthAnchor.constraint(equalToConstant: width - 36).isActive = true
        feedback.heightAnchor.constraint(greaterThanOrEqualToConstant: 34).isActive = true
        show(page)
        panel.setFrameTopLeftPoint(NSPoint(x: screen.maxX - width - 20, y: screen.maxY - 26))
    }

    func present() { panel.orderFront(nil) }

    func show(_ next: Page) {
        page = next
        earliestAction = .now + .milliseconds(550)
        let anchor = NSPoint(x: panel.frame.minX, y: panel.frame.maxY)
        let available = panel.screen?.visibleFrame.height ?? 700
        let view = NSView()
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let inside = width - 36
        func line(_ string: String, title: Bool = false) {
            let label = NSTextField(wrappingLabelWithString: string)
            label.font = .systemFont(ofSize: title ? 16 : 13, weight: title ? .semibold : .regular)
            label.preferredMaxLayoutWidth = inside
            label.maximumNumberOfLines = 0
            label.widthAnchor.constraint(equalToConstant: inside).isActive = true
            stack.addArrangedSubview(label)
        }
        func passage(_ string: String, height: CGFloat) {
            let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: inside, height: height))
            scroll.hasVerticalScroller = true
            scroll.borderType = .bezelBorder
            let text = NSTextView(frame: NSRect(x: 0, y: 0, width: inside - 18, height: height - 2))
            text.isRichText = false
            text.isEditable = false
            text.isSelectable = false
            text.isAutomaticLinkDetectionEnabled = false
            text.isHorizontallyResizable = false
            text.isVerticallyResizable = true
            text.autoresizingMask = [.width]
            text.textContainer?.widthTracksTextView = true
            text.textContainerInset = NSSize(width: 6, height: 6)
            text.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
            text.string = string
            scroll.documentView = text
            scroll.widthAnchor.constraint(equalToConstant: inside).isActive = true
            scroll.heightAnchor.constraint(equalToConstant: height).isActive = true
            stack.addArrangedSubview(scroll)
        }
        switch next {
        case .capture:
            line("Choose a passage in TextEdit", title: true)
            line(
                "Switch to TextEdit. Select up to 3,200 characters in an editable document. Keep TextEdit in front when you click Read Selection."
            )
            line(
                "You can review the selected text here before sharing it with OpenDawn. Avoid private or sensitive content."
            )
            action.title = "Read Selection"
        case .preview(let original):
            line("Share this selection with OpenDawn?", title: true)
            line(
                "Check the entire passage. Only this text will appear in the OpenDawn editor. You decide whether to send it to your local model."
            )
            passage(original, height: max(90, min(260, available - 330)))
            action.title = "Use in OpenDawn"
        case .replace(let proposal):
            let height = max(60, min(140, (available - 360) / 2))
            line("Replace the selected text?", title: true)
            line(
                "Return to the original TextEdit document. Keep that selection unchanged. Formatting may change and TextEdit may save automatically."
            )
            line("Original selection")
            passage(proposal.before, height: height)
            line("Replacement")
            passage(proposal.after, height: height)
            action.title = "Replace Selection"
        }
        feedback.removeFromSuperview()
        feedback.textColor = .secondaryLabelColor
        feedback.stringValue = "This panel closes automatically after 90 seconds."
        feedback.preferredMaxLayoutWidth = inside
        feedback.maximumNumberOfLines = 0
        stack.addArrangedSubview(feedback)
        action.removeFromSuperview()
        action.isEnabled = true
        let dismiss = NSButton(title: "Cancel", target: self, action: #selector(cancel))
        dismiss.controlSize = .large
        dismiss.bezelStyle = .rounded
        let buttons = NSStackView(views: [dismiss, action])
        buttons.spacing = 8
        stack.addArrangedSubview(buttons)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 18),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -18),
            stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -16),
        ])
        let size = view.fittingSize
        view.frame = NSRect(x: 0, y: 0, width: width, height: size.height)
        panel.contentView = view
        panel.setContentSize(view.frame.size)
        panel.setFrameTopLeftPoint(anchor)
        if let frame = panel.screen?.visibleFrame, panel.frame.minY < frame.minY {
            panel.setFrameOrigin(NSPoint(x: panel.frame.minX, y: frame.minY))
        }
    }

    func busy(_ value: Bool) { action.isEnabled = !value }

    func retry(_ note: String) {
        feedback.stringValue = note
        feedback.textColor = .systemRed
        action.isEnabled = true
    }

    func dismiss() {
        panel.delegate = nil
        panel.orderOut(nil)
        panel.contentView = nil
        panel.close()
        onAction = nil
        onCancel = nil
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        cancel()
        return false
    }

    @objc private func advance() {
        guard action.isEnabled, panel.isVisible, ContinuousClock.now >= earliestAction else { return }
        onAction?()
    }

    @objc private func cancel() { onCancel?() }
}
