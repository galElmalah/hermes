import Foundation

// Pure, value-type edits over a workout's steps (`[StructureNode]`), the Swift side of
// packages/core/src/workout/structure.ts: ids, paths, insert/remove/move/duplicate, wrapping in a
// repeat, and the flat row list the step editor shows (with drag-and-drop between levels).
//
// Nesting rule (domain.ts): the top level holds steps and repeats; a repeat holds steps and inner
// repeats; an inner repeat holds steps only (depth ≤ 2). A node is addressed by its path: the index at
// each level, `[2]` = third top-level node, `[2, 0]` = first child of that repeat.
//
// Every operation returns new nodes and keeps the ids of the nodes it keeps (they are SwiftUI
// identities); an invalid edit (bad path, nesting too deep) returns the input unchanged.

public typealias NodePath = [Int]

public enum StepTree {
    /// Deepest repeat nesting allowed (a repeat inside a repeat).
    public static let maxRepeatDepth = 2

    // MARK: Ids

    /// A short random id, like core's `newId` ("s_3k9…" for steps, "r_…" for repeats).
    public static func newId(_ prefix: String) -> String {
        prefix + "_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(12)
    }

    /// Deep copy with fresh ids on the node and every descendant.
    public static func cloneWithNewIds(_ node: StructureNode) -> StructureNode {
        var copy = node
        copy.id = newId(node.kind == .repeat ? "r" : "s")
        if let kids = node.steps { copy.steps = kids.map(cloneWithNewIds) }
        return copy
    }

    /// Fresh ids for every node (e.g. steps parsed from text or taken from a template).
    public static func reassignIds(_ nodes: [StructureNode]) -> [StructureNode] { nodes.map(cloneWithNewIds) }

    // MARK: Lookup

    /// Repeat levels inside a node: a step 0, a repeat of steps 1, a repeat holding a repeat 2.
    public static func height(_ node: StructureNode) -> Int {
        guard node.kind == .repeat else { return 0 }
        return 1 + ((node.steps ?? []).map(height).max() ?? 0)
    }

    /// Whether `node` may live inside the container at `parent` ([] = top level).
    public static func canPlace(_ node: StructureNode, in parent: NodePath) -> Bool {
        height(node) <= maxRepeatDepth - parent.count
    }

    public static func node(_ nodes: [StructureNode], at path: NodePath) -> StructureNode? {
        guard let first = path.first, nodes.indices.contains(first) else { return nil }
        let n = nodes[first]
        if path.count == 1 { return n }
        guard n.kind == .repeat else { return nil }
        return node(n.steps ?? [], at: Array(path.dropFirst()))
    }

    /// The path of the node with `id`, depth first.
    public static func path(of id: String, in nodes: [StructureNode]) -> NodePath? {
        for (i, n) in nodes.enumerated() {
            if n.id == id { return [i] }
            if n.kind == .repeat, let sub = path(of: id, in: n.steps ?? []) { return [i] + sub }
        }
        return nil
    }

    /// Children of the container at `parent` ([] = top level), nil when it isn't a repeat.
    static func children(_ nodes: [StructureNode], at parent: NodePath) -> [StructureNode]? {
        if parent.isEmpty { return nodes }
        guard let n = node(nodes, at: parent), n.kind == .repeat else { return nil }
        return n.steps ?? []
    }

    static func withChildren(_ nodes: [StructureNode], at parent: NodePath, _ kids: [StructureNode]) -> [StructureNode] {
        guard let first = parent.first else { return kids }
        guard nodes.indices.contains(first), nodes[first].kind == .repeat else { return nodes }
        var copy = nodes
        copy[first].steps = withChildren(copy[first].steps ?? [], at: Array(parent.dropFirst()), kids)
        return copy
    }

    /// Every step in document order (repeats not expanded).
    public static func allSteps(_ nodes: [StructureNode]) -> [StructureNode] {
        nodes.flatMap { $0.kind == .repeat ? allSteps($0.steps ?? []) : [$0] }
    }

    /// Executable steps once every repeat is expanded.
    public static func unrolledCount(_ nodes: [StructureNode]) -> Int {
        nodes.reduce(0) { sum, n in
            n.kind == .repeat ? sum + max(1, n.count ?? 1) * unrolledCount(n.steps ?? []) : sum + 1
        }
    }

    // MARK: Edits

    /// Replace the node at `path` with `transform(node)` (refused when the result would nest too deep).
    public static func update(_ nodes: [StructureNode], at path: NodePath, _ transform: (StructureNode) -> StructureNode) -> [StructureNode] {
        guard let last = path.last else { return nodes }
        let parent = Array(path.dropLast())
        guard var kids = children(nodes, at: parent), kids.indices.contains(last) else { return nodes }
        let next = transform(kids[last])
        guard canPlace(next, in: parent) else { return nodes }
        kids[last] = next
        return withChildren(nodes, at: parent, kids)
    }

    /// Insert `node` so it ends up at `path` (the last index may equal the parent's count to append).
    public static func insert(_ nodes: [StructureNode], _ node: StructureNode, at path: NodePath) -> [StructureNode] {
        guard let i = path.last else { return nodes }
        let parent = Array(path.dropLast())
        guard var kids = children(nodes, at: parent), i >= 0, i <= kids.count, canPlace(node, in: parent) else { return nodes }
        kids.insert(node, at: i)
        return withChildren(nodes, at: parent, kids)
    }

    /// Append `node` to the container at `parent` ([] = the end of the workout).
    public static func append(_ nodes: [StructureNode], _ node: StructureNode, to parent: NodePath = []) -> [StructureNode] {
        guard let kids = children(nodes, at: parent) else { return nodes }
        return insert(nodes, node, at: parent + [kids.count])
    }

    static func removeRaw(_ nodes: [StructureNode], at path: NodePath) -> [StructureNode] {
        guard let i = path.last else { return nodes }
        let parent = Array(path.dropLast())
        guard var kids = children(nodes, at: parent), kids.indices.contains(i) else { return nodes }
        kids.remove(at: i)
        return withChildren(nodes, at: parent, kids)
    }

    /// Drop repeats that have no steps left (recursively).
    public static func pruneEmptyRepeats(_ nodes: [StructureNode]) -> [StructureNode] {
        nodes.compactMap { n in
            guard n.kind == .repeat else { return n }
            let kids = pruneEmptyRepeats(n.steps ?? [])
            if kids.isEmpty { return nil }
            var copy = n
            copy.steps = kids
            return copy
        }
    }

    /// Remove the node at `path`; a repeat left empty goes too.
    public static func remove(_ nodes: [StructureNode], at path: NodePath) -> [StructureNode] {
        let out = removeRaw(nodes, at: path)
        return out == nodes ? nodes : pruneEmptyRepeats(out)
    }

    /// Insert a deep copy (fresh ids) right after the node at `path`.
    public static func duplicate(_ nodes: [StructureNode], at path: NodePath) -> [StructureNode] {
        guard let n = node(nodes, at: path), let last = path.last else { return nodes }
        return insert(nodes, cloneWithNewIds(n), at: Array(path.dropLast()) + [last + 1])
    }

    /// Set a repeat's count (≥ 1, ≤ 99).
    public static func setCount(_ nodes: [StructureNode], at path: NodePath, _ count: Int) -> [StructureNode] {
        guard let n = node(nodes, at: path), n.kind == .repeat else { return nodes }
        let c = min(99, max(1, count))
        if c == n.count { return nodes }
        return update(nodes, at: path) { var r = $0; r.count = c; return r }
    }

    /// Wrap the node at `path` in a new repeat (×`count`); refused when it would nest too deep.
    public static func wrapInRepeat(_ nodes: [StructureNode], at path: NodePath, count: Int = 2) -> [StructureNode] {
        guard let n = node(nodes, at: path) else { return nodes }
        let block = StructureNode.repeatBlock(id: newId("r"), count: max(1, count), steps: [n])
        return update(nodes, at: path) { _ in block }
    }

    /// Replace the repeat at `path` by its children (once).
    public static func unwrap(_ nodes: [StructureNode], at path: NodePath) -> [StructureNode] {
        guard let n = node(nodes, at: path), n.kind == .repeat, let i = path.last else { return nodes }
        let parent = Array(path.dropLast())
        guard var kids = children(nodes, at: parent) else { return nodes }
        kids.replaceSubrange(i...i, with: n.steps ?? [])
        return withChildren(nodes, at: parent, kids)
    }

    /// Expand the repeat at `path` into `count` copies of its children (the first copy keeps the ids).
    public static func unroll(_ nodes: [StructureNode], at path: NodePath) -> [StructureNode] {
        guard let n = node(nodes, at: path), n.kind == .repeat, let i = path.last else { return nodes }
        let parent = Array(path.dropLast())
        guard var kids = children(nodes, at: parent) else { return nodes }
        var items: [StructureNode] = []
        for k in 0..<max(1, n.count ?? 1) {
            items += k == 0 ? (n.steps ?? []) : (n.steps ?? []).map(cloneWithNewIds)
        }
        kids.replaceSubrange(i...i, with: items)
        return withChildren(nodes, at: parent, kids)
    }

    /// Move the node at `from` to `to` (core's `moveNode`): `to` is expressed in the ORIGINAL tree —
    /// within the same parent it is the final index; into another container the node is inserted
    /// before the node currently at `to` (or appended when one past the end). Moving a repeat into
    /// itself, or deeper than allowed, is refused.
    public static func move(_ nodes: [StructureNode], from: NodePath, to: NodePath) -> [StructureNode] {
        guard let n = node(nodes, at: from), !to.isEmpty else { return nodes }
        let isPrefix = from.count <= to.count && zip(from, to).allSatisfy { $0 == $1 }
        let sameParent = from.count == to.count && zip(from.dropLast(), to.dropLast()).allSatisfy { $0 == $1 }
        if isPrefix && !sameParent { return nodes }
        if sameParent && from.last == to.last { return nodes }
        var adjusted = to
        if !sameParent {
            let d = from.count - 1
            let sharesParent = zip(from.prefix(d), to).allSatisfy { $0 == $1 }
            if to.count > d && sharesParent && to[d] > from[d] { adjusted[d] -= 1 }
        }
        let removed = removeRaw(nodes, at: from)
        let parent = Array(adjusted.dropLast())
        guard children(removed, at: parent) != nil, canPlace(n, in: parent) else { return nodes }
        let out = insert(removed, n, at: adjusted)
        return out == removed ? nodes : pruneEmptyRepeats(out)
    }

    // MARK: Flat rows (the editor's list)

    /// One row of the editor: a step, a repeat's header, or a repeat's footer (its "add" row, which
    /// also marks where the repeat ends for drag and drop).
    public struct Row: Hashable, Sendable, Identifiable {
        public enum Kind: Hashable, Sendable { case step, repeatHeader, repeatFooter }
        public var kind: Kind
        /// the node's path (a footer carries its repeat's path)
        public var path: NodePath
        public var nodeId: String
        /// 0 at the top level
        public var depth: Int
        public var id: String { kind == .repeatFooter ? nodeId + "#end" : nodeId }
    }

    public static func rows(_ nodes: [StructureNode], prefix: NodePath = []) -> [Row] {
        var out: [Row] = []
        for (i, n) in nodes.enumerated() {
            let path = prefix + [i]
            if n.kind == .repeat {
                out.append(Row(kind: .repeatHeader, path: path, nodeId: n.id, depth: prefix.count))
                out += rows(n.steps ?? [], prefix: path)
                out.append(Row(kind: .repeatFooter, path: path, nodeId: n.id, depth: prefix.count))
            } else {
                out.append(Row(kind: .step, path: path, nodeId: n.id, depth: prefix.count))
            }
        }
        return out
    }

    /// Rows a dragged row carries along: a step itself, a repeat its whole block up to its footer.
    static func blockRange(_ rows: [Row], _ index: Int) -> ClosedRange<Int>? {
        guard rows.indices.contains(index) else { return nil }
        let r = rows[index]
        switch r.kind {
        case .step: return index...index
        case .repeatFooter: return nil
        case .repeatHeader:
            guard let end = rows[index...].firstIndex(where: { $0.kind == .repeatFooter && $0.nodeId == r.nodeId }) else { return nil }
            return index...end
        }
    }

    /// Drag and drop in the flat list (SwiftUI `onMove` semantics: `destination` is the row index,
    /// in the list before the move, that the dragged row lands in front of; `rows.count` = the end).
    /// The landing spot decides the level: right after a repeat's header or among its children =
    /// inside that repeat; after its footer = after the repeat. Refused (input returned) when the
    /// target nests too deep or a repeat is dropped inside itself.
    public static func moveRow(_ nodes: [StructureNode], from source: Int, to destination: Int) -> [StructureNode] {
        let all = rows(nodes)
        guard let block = blockRange(all, source), destination >= 0, destination <= all.count else { return nodes }
        if destination > block.lowerBound && destination <= block.upperBound + 1 { return nodes } // onto itself
        let moving = all[source]
        guard let node = node(nodes, at: moving.path) else { return nodes }
        let removed = removeRaw(nodes, at: moving.path)
        let rest = rows(removed)
        let at = destination > block.upperBound ? destination - block.count : destination
        let prev = at > 0 && rest.indices.contains(at - 1) ? rest[at - 1] : nil
        let target: NodePath
        switch prev?.kind {
        case nil: target = [0]
        case .repeatHeader?: target = prev!.path + [0]
        case .step?, .repeatFooter?: target = Array(prev!.path.dropLast()) + [prev!.path.last! + 1]
        }
        guard canPlace(node, in: Array(target.dropLast())) else { return nodes }
        let out = insert(removed, node, at: target)
        return out == removed ? nodes : pruneEmptyRepeats(out)
    }

    /// The `destination` for moving row `index` one place up (`-1`) or down (`+1`) in the list,
    /// for VoiceOver's move actions and keyboard shortcuts; nil at either end.
    public static func nudgeDestination(_ nodes: [StructureNode], row index: Int, by delta: Int) -> Int? {
        let all = rows(nodes)
        guard let block = blockRange(all, index) else { return nil }
        if delta < 0 { return block.lowerBound > 0 ? block.lowerBound - 1 : nil }
        return block.upperBound + 2 <= all.count ? block.upperBound + 2 : nil
    }
}
