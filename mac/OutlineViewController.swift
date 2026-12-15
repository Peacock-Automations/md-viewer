import AppKit

/// One heading from the page's `{ type: "outline" }` message.
struct OutlineItem: Equatable {
    let level: Int
    let text: String
    let index: Int
}

/// Native source-list sidebar listing the document's headings (H1 to H3,
/// indented by level). Selecting a row scrolls the page to that heading; the
/// page's `activeHeading` messages move the selection while scrolling.
final class OutlineViewController: NSViewController, NSTableViewDataSource, NSTableViewDelegate {
    /// Called with the heading `index` when the user picks a row.
    var onSelectHeading: ((Int) -> Void)?

    private(set) var items: [OutlineItem] = []
    private let tableView = NSTableView()
    private let scrollView = NSScrollView()
    private let emptyLabel = NSTextField(labelWithString: "No headings")
    /// Selection changes made in code (activeHeading) must not scroll the page.
    private var changingSelectionInCode = false
    private var activeIndex: Int?

    private static let cellID = NSUserInterfaceItemIdentifier("OutlineCell")

    override func loadView() {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 220, height: 400))

        let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("heading"))
        column.resizingMask = .autoresizingMask
        tableView.addTableColumn(column)
        tableView.headerView = nil
        tableView.style = .sourceList
        tableView.rowSizeStyle = .default
        tableView.usesAutomaticRowHeights = false
        tableView.rowHeight = 24
        tableView.allowsEmptySelection = true
        tableView.allowsMultipleSelection = false
        tableView.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        tableView.dataSource = self
        tableView.delegate = self
        tableView.setAccessibilityLabel("Outline")

        scrollView.documentView = tableView
        scrollView.hasVerticalScroller = true
        scrollView.hasHorizontalScroller = false
        scrollView.autohidesScrollers = true
        scrollView.drawsBackground = false
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(scrollView)

        emptyLabel.font = .systemFont(ofSize: NSFont.systemFontSize)
        emptyLabel.textColor = .secondaryLabelColor
        emptyLabel.alignment = .center
        emptyLabel.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(emptyLabel)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: root.topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            scrollView.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            emptyLabel.centerXAnchor.constraint(equalTo: root.centerXAnchor),
            emptyLabel.centerYAnchor.constraint(equalTo: root.centerYAnchor),
            emptyLabel.leadingAnchor.constraint(greaterThanOrEqualTo: root.leadingAnchor, constant: 12),
        ])
        view = root
        updateEmptyState()
    }

    // MARK: Updates from the page

    func setItems(_ newItems: [OutlineItem]) {
        guard newItems != items else { return }
        items = newItems
        guard isViewLoaded else { return }
        tableView.reloadData()
        updateEmptyState()
        if let activeIndex { setActiveHeading(activeIndex) }
    }

    /// Highlights the heading with page index `index` (nil clears).
    func setActiveHeading(_ index: Int?) {
        activeIndex = index
        guard isViewLoaded else { return }
        changingSelectionInCode = true
        defer { changingSelectionInCode = false }
        if let index, let row = items.firstIndex(where: { $0.index == index }) {
            if tableView.selectedRow != row {
                tableView.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
            }
            tableView.scrollRowToVisible(row)
        } else {
            tableView.deselectAll(nil)
        }
    }

    /// Test hook: select `row` as a user click would (scrolls the page).
    func selectRowAsUser(_ row: Int) {
        guard row >= 0, row < items.count else { return }
        tableView.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
    }

    var selectedHeadingIndex: Int? {
        let row = tableView.selectedRow
        return row >= 0 && row < items.count ? items[row].index : nil
    }

    private func updateEmptyState() {
        emptyLabel.isHidden = !items.isEmpty
    }

    // MARK: Table

    func numberOfRows(in tableView: NSTableView) -> Int { items.count }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let item = items[row]
        let cell = (tableView.makeView(withIdentifier: Self.cellID, owner: self) as? OutlineCellView)
            ?? OutlineCellView(identifier: Self.cellID)
        cell.configure(with: item)
        return cell
    }

    func tableViewSelectionDidChange(_ notification: Notification) {
        guard !changingSelectionInCode else { return }
        let row = tableView.selectedRow
        guard row >= 0, row < items.count else { return }
        activeIndex = items[row].index
        onSelectHeading?(items[row].index)
    }
}

/// A row: the heading text, indented 14 points per level below H1. H1 rows
/// are medium weight; H3 rows use the secondary label colour.
private final class OutlineCellView: NSTableCellView {
    private let label = NSTextField(labelWithString: "")
    private var leading: NSLayoutConstraint!

    init(identifier: NSUserInterfaceItemIdentifier) {
        super.init(frame: .zero)
        self.identifier = identifier
        label.lineBreakMode = .byTruncatingTail
        label.cell?.truncatesLastVisibleLine = true
        label.maximumNumberOfLines = 1
        label.translatesAutoresizingMaskIntoConstraints = false
        label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        addSubview(label)
        textField = label
        leading = label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 4)
        NSLayoutConstraint.activate([
            leading,
            label.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -4),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configure(with item: OutlineItem) {
        let level = max(1, min(item.level, 3))
        label.stringValue = item.text.isEmpty ? "Untitled heading" : item.text
        label.toolTip = item.text
        // Hierarchy by weight and indent only: secondaryLabelColor, and an 11pt H3 whose stems never fill a pixel,
        // both measured under 4.5:1 on the light sidebar.
        label.font = level == 1
            ? .systemFont(ofSize: NSFont.systemFontSize, weight: .medium)
            : .systemFont(ofSize: NSFont.systemFontSize)
        label.textColor = .labelColor
        leading.constant = 4 + CGFloat(level - 1) * 14
        setAccessibilityLabel("Heading level \(level): \(label.stringValue)")
    }
}
