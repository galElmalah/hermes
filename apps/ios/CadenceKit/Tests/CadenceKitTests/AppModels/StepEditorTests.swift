import XCTest
@testable import CadenceKit

/// The step editor's model: tree edits (core/workout/structure.ts semantics), drag and drop in the
/// flat list, undo, presets/templates, totals and the step sheet's conversions.
final class StepEditorTests: XCTestCase {
    private func s(_ id: String, _ role: StepRole = .active, sec: Double = 60) -> StructureNode {
        .step(id: id, role: role, measure: .time(sec))
    }
    private func r(_ id: String, _ count: Int, _ steps: StructureNode...) -> StructureNode {
        .repeatBlock(id: id, count: count, steps: steps)
    }
    /// wu, 5×(a, b), cd
    private var sample: [StructureNode] { [s("wu", .warmup), r("R", 5, s("a"), s("b", .recovery)), s("cd", .cooldown)] }

    /// "wu R[a b] cd": the shape of a tree by ids.
    private func shape(_ nodes: [StructureNode]) -> String {
        nodes.map { $0.kind == .repeat ? "\($0.id)[\(shape($0.steps ?? []))]" : $0.id }.joined(separator: " ")
    }

    // MARK: Sport changes

    func testMisfitTargetsAfterASportChange() {
        var pace = s("a"); pace.target = Target(type: .pace, lowMps: 3.6, highMps: 3.8)
        var hr = s("b", .recovery); hr.target = Target(type: .hrZone, zone: 2)
        var ramp = s("wu", .warmup); ramp.target = Target(type: .ramp, basis: "pace_pct", from: 75, to: 88)
        let nodes = [ramp, r("R", 4, pace, hr), s("cd", .cooldown)]
        XCTAssertEqual(StepTargets.misfitCount(nodes, sport: .run), 0)
        XCTAssertEqual(StepTargets.misfitCount(nodes, sport: .bike), 2, "pace and a pace ramp cannot be used on a ride")
        XCTAssertEqual(StepTargets.misfitCount(nodes, sport: .swim), 2, "heart rate and ramps are not offered for swims")

        var draft = StepsDraft(nodes: nodes)
        XCTAssertTrue(draft.clearMisfitTargets(sport: .bike))
        XCTAssertEqual(StepTargets.misfitCount(draft.nodes, sport: .bike), 0)
        XCTAssertNil(draft.node(at: [0])?.target)
        XCTAssertNil(draft.node(at: [1, 0])?.target)
        XCTAssertEqual(draft.node(at: [1, 1])?.target?.zone, 2, "heart rate stays on a ride")
        XCTAssertFalse(draft.clearMisfitTargets(sport: .bike), "nothing left to clear")
        XCTAssertTrue(draft.undo())
        XCTAssertEqual(draft.nodes, nodes)
    }

    // MARK: Tree edits

    func testLookupAndHeight() {
        let n = sample
        XCTAssertEqual(StepTree.node(n, at: [1, 1])?.id, "b")
        XCTAssertNil(StepTree.node(n, at: [0, 0]), "a step has no children")
        XCTAssertNil(StepTree.node(n, at: [9]))
        XCTAssertEqual(StepTree.path(of: "b", in: n), [1, 1])
        XCTAssertEqual(StepTree.height(n[1]), 1)
        XCTAssertEqual(StepTree.height(r("o", 2, r("i", 2, s("x")))), 2)
        XCTAssertEqual(StepTree.unrolledCount(n), 12)
        XCTAssertEqual(StepTree.allSteps(n).map(\.id), ["wu", "a", "b", "cd"])
    }

    func testInsertAppendAndDepthLimit() {
        var n = StepTree.insert(sample, s("x"), at: [1, 0])
        XCTAssertEqual(shape(n), "wu R[x a b] cd")
        n = StepTree.append(n, s("y"))
        XCTAssertEqual(shape(n), "wu R[x a b] cd y")
        n = StepTree.append(n, s("z"), to: [1])
        XCTAssertEqual(shape(n), "wu R[x a b z] cd y")
        // a repeat holding a repeat can't go inside a repeat (depth 3)
        let deep = r("o", 2, r("i", 2, s("q")))
        XCTAssertEqual(StepTree.insert(sample, deep, at: [1, 0]), sample)
        XCTAssertEqual(shape(StepTree.insert(sample, r("i", 2, s("q")), at: [1, 0])), "wu R[i[q] a b] cd", "one inner level is fine")
        XCTAssertEqual(StepTree.insert(sample, s("x"), at: [7]), sample, "bad index")
    }

    func testRemovePrunesEmptyRepeats() {
        XCTAssertEqual(shape(StepTree.remove(sample, at: [1, 0])), "wu R[b] cd")
        let once = StepTree.remove(sample, at: [1, 0])
        XCTAssertEqual(shape(StepTree.remove(once, at: [1, 0])), "wu cd", "a repeat left empty goes too")
        XCTAssertEqual(shape(StepTree.remove(sample, at: [1])), "wu cd")
    }

    func testDuplicateGivesFreshIds() {
        let n = StepTree.duplicate(sample, at: [1])
        XCTAssertEqual(n.count, 4)
        XCTAssertEqual(n[1], sample[1])
        XCTAssertNotEqual(n[2].id, "R")
        XCTAssertEqual(n[2].count, 5)
        let ids = [n[2].id] + (n[2].steps ?? []).map(\.id)
        XCTAssertTrue(Set(ids).isDisjoint(with: ["R", "a", "b"]))
        XCTAssertEqual((n[2].steps ?? []).map(\.role), [.active, .recovery])
    }

    func testCountWrapUnwrapUnroll() {
        XCTAssertEqual(StepTree.setCount(sample, at: [1], 8)[1].count, 8)
        XCTAssertEqual(StepTree.setCount(sample, at: [1], 0)[1].count, 1, "at least once")
        XCTAssertEqual(StepTree.setCount(sample, at: [0], 3), sample, "not a repeat")

        let wrapped = StepTree.wrapInRepeat(sample, at: [2])
        XCTAssertEqual(wrapped[2].kind, .repeat)
        XCTAssertEqual(wrapped[2].count, 2)
        XCTAssertEqual(wrapped[2].steps?.first?.id, "cd")
        let inner = StepTree.wrapInRepeat(sample, at: [1, 0])
        XCTAssertEqual(StepTree.node(inner, at: [1, 0])?.kind, .repeat, "a step in a repeat can become an inner repeat")
        XCTAssertEqual(StepTree.wrapInRepeat(inner, at: [1]), inner, "but that repeat can't be wrapped again (depth 3)")

        XCTAssertEqual(shape(StepTree.unwrap(sample, at: [1])), "wu a b cd")
        let unrolled = StepTree.unroll(StepTree.setCount(sample, at: [1], 2), at: [1])
        XCTAssertEqual(unrolled.count, 6)
        XCTAssertEqual(Array(unrolled[1...2].map(\.id)), ["a", "b"], "the first copy keeps the ids")
        XCTAssertEqual(Set(unrolled.map(\.id)).count, 6)
    }

    func testPathMoveMatchesCoreSemantics() {
        XCTAssertEqual(shape(StepTree.move(sample, from: [0], to: [2])), "R[a b] cd wu")
        XCTAssertEqual(shape(StepTree.move(sample, from: [2], to: [1, 1])), "wu R[a cd b]", "into a repeat")
        XCTAssertEqual(shape(StepTree.move(sample, from: [1, 0], to: [0])), "a wu R[b] cd", "out of a repeat")
        XCTAssertEqual(shape(StepTree.move(sample, from: [1, 0], to: [3])), "wu R[b] cd a", "to the end")
        XCTAssertEqual(StepTree.move(sample, from: [1], to: [1, 0]), sample, "into itself")
    }

    // MARK: Flat list (drag and drop)

    func testRowsListHeadersChildrenAndFooters() {
        let rows = StepTree.rows(sample)
        XCTAssertEqual(rows.map(\.id), ["wu", "R", "a", "b", "R#end", "cd"])
        XCTAssertEqual(rows.map(\.depth), [0, 0, 1, 1, 0, 0])
        XCTAssertEqual(rows[4].kind, .repeatFooter)
        XCTAssertEqual(rows[3].path, [1, 1])
    }

    func testDragStepsBetweenLevels() {
        // rows: 0 wu · 1 R · 2 a · 3 b · 4 R#end · 5 cd
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 5, to: 2)), "wu R[cd a b]", "right after the header = first in the repeat")
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 5, to: 4)), "wu R[a b cd]", "before the footer = last in the repeat")
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 0, to: 5)), "R[a b] wu cd", "after the footer = after the repeat")
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 2, to: 0)), "a wu R[b] cd", "out to the top")
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 2, to: 6)), "wu R[b] cd a", "out to the end")
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 2, to: 4)), "wu R[b a] cd", "reorder inside")
        XCTAssertEqual(StepTree.moveRow(sample, from: 2, to: 3), sample, "dropping where it was")
    }

    func testDragRepeatsAsABlock() {
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 1, to: 0)), "R[a b] wu cd")
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 1, to: 6)), "wu cd R[a b]")
        XCTAssertEqual(StepTree.moveRow(sample, from: 1, to: 3), sample, "into itself")
        XCTAssertEqual(StepTree.moveRow(sample, from: 4, to: 0), sample, "a footer doesn't move")
        // one repeat into another (one inner level is allowed)
        let two = sample + [r("S", 2, s("x"))]
        // rows: 0 wu · 1 R · 2 a · 3 b · 4 R#end · 5 cd · 6 S · 7 x · 8 S#end
        XCTAssertEqual(shape(StepTree.moveRow(two, from: 6, to: 3)), "wu R[a S[x] b] cd")
        // a repeat holding a repeat can't go inside another
        let nested = [r("O", 2, r("I", 2, s("x"))), r("R", 2, s("a"))]
        // rows: 0 O · 1 I · 2 x · 3 I#end · 4 O#end · 5 R · 6 a · 7 R#end
        XCTAssertEqual(StepTree.moveRow(nested, from: 0, to: 7), nested)
    }

    func testDragOutOfARepeatRemovesItWhenEmpty() {
        let one = [r("R", 3, s("a")), s("cd")]
        // rows: 0 R · 1 a · 2 R#end · 3 cd
        XCTAssertEqual(shape(StepTree.moveRow(one, from: 1, to: 4)), "cd a")
    }

    func testNudgeUpAndDown() {
        // rows: 0 wu · 1 R · 2 a · 3 b · 4 R#end · 5 cd
        XCTAssertNil(StepTree.nudgeDestination(sample, row: 0, by: -1))
        let down = StepTree.nudgeDestination(sample, row: 0, by: 1)!
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 0, to: down)), "R[wu a b] cd", "down into the repeat")
        let up = StepTree.nudgeDestination(sample, row: 5, by: -1)!
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 5, to: up)), "wu R[a b cd]", "up into the repeat's end")
        let out = StepTree.nudgeDestination(sample, row: 3, by: 1)!
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 3, to: out)), "wu R[a] b cd", "down out of the repeat")
        let block = StepTree.nudgeDestination(sample, row: 1, by: 1)!
        XCTAssertEqual(shape(StepTree.moveRow(sample, from: 1, to: block)), "wu cd R[a b]", "a repeat moves past the next row")
        XCTAssertNil(StepTree.nudgeDestination(sample, row: 5, by: 1))
    }

    // MARK: Draft and undo

    func testDraftUndoesEveryEdit() {
        var d = StepsDraft(nodes: sample)
        XCTAssertFalse(d.canUndo)
        XCTAssertEqual(d.delete(at: [0])?.node.id, "wu")
        XCTAssertTrue(d.duplicate(at: [0]))
        XCTAssertTrue(d.setCount(at: [0], 6))
        XCTAssertFalse(d.setCount(at: [0], 6), "no change, no history")
        XCTAssertTrue(d.moveRow(from: 0, to: d.rows.count))
        XCTAssertEqual(d.nodes.count, 3)
        while d.canUndo { d.undo() }
        XCTAssertEqual(d.nodes, sample)
        XCTAssertNil(d.delete(at: [9]))
    }

    func testRestoreAfterDelete() {
        var d = StepsDraft(nodes: sample)
        let b = d.delete(at: [1, 1])!
        XCTAssertEqual(b.node.id, "b")
        XCTAssertEqual(b.parentId, "R")
        d.duplicate(at: [0])  // another edit in between moves the repeat to [2]
        XCTAssertTrue(d.restore(b))
        XCTAssertEqual(d.path(of: "b"), [2, 1], "back in its repeat")
        XCTAssertFalse(d.restore(b), "already back")

        // the repeat went with its last step: the step comes back at the top level
        var e = StepsDraft(nodes: [s("wu"), r("R", 2, s("a")), s("cd")])
        let a = e.delete(at: [1, 0])!
        XCTAssertEqual(shape(e.nodes), "wu cd")
        XCTAssertTrue(e.restore(a))
        XCTAssertEqual(shape(e.nodes), "wu a cd")

        var f = StepsDraft(nodes: sample)
        let wu = f.delete(at: [0])!
        XCTAssertTrue(f.restore(wu))
        XCTAssertEqual(f.nodes, sample)
    }

    func testReplaceKeepsTheIdAndLabelsAreTrimmed() {
        var d = StepsDraft(nodes: sample)
        d.replace(at: [1, 0], with: .step(id: "other", role: .active, measure: .distance(400)))
        XCTAssertEqual(d.node(at: [1, 0])?.id, "a")
        XCTAssertEqual(d.node(at: [1, 0])?.measure, .distance(400))
        d.setLabel(at: [1], "  Main set ")
        XCTAssertEqual(d.node(at: [1])?.label, "Main set")
        d.setLabel(at: [1], " ")
        XCTAssertNil(d.node(at: [1])?.label)
    }

    func testStructureIsNilWithoutSteps() {
        XCTAssertNil(StepsDraft().structure)
        var d = StepsDraft(WorkoutStructure(steps: sample, poolLengthM: 25))
        XCTAssertEqual(d.structure?.poolLengthM, 25)
        d.replaceAll([])
        XCTAssertNil(d.structure)
    }

    // MARK: Presets and templates

    func testPresetsPerSport() {
        let run = StepContext(sport: .run)
        let wu = StepPresets.node(.warmup, context: run)
        XCTAssertEqual(wu.role, .warmup)
        XCTAssertEqual(wu.measure, .time(900))
        XCTAssertNil(wu.target, "no target is forced on the athlete")
        let rep = StepPresets.node(.repeatBlock, context: run)
        XCTAssertEqual(rep.kind, .repeat)
        XCTAssertEqual(rep.count, 5)
        XCTAssertEqual(rep.steps?.map(\.role), [.active, .recovery])

        let bike = StepPresets.node(.active, context: StepContext(sport: .bike))
        XCTAssertEqual(bike.target?.type, .powerPct)
        XCTAssertEqual(StepPresets.node(.warmup, context: StepContext(sport: .bike)).target?.type, .ramp)

        let swim = StepPresets.node(.active, context: StepContext(sport: .swim))
        XCTAssertEqual(swim.measure, .distance(100))
        XCTAssertEqual(swim.swim?.stroke, .free)
        XCTAssertEqual(StepPresets.node(.recovery, context: StepContext(sport: .swim)).role, .rest)

        let ex = StepPresets.node(.exercise, context: StepContext(sport: .strength))
        XCTAssertEqual(ex.strength?.sets, 3)
        XCTAssertEqual(ex.measure, .reps(8), "the measure mirrors the reps, like the text parser")
        XCTAssertEqual(StepPreset.menu(for: .strength), [.exercise, .rest, .repeatBlock])
        // fresh ids each time
        XCTAssertNotEqual(StepPresets.node(.active, context: run).id, StepPresets.node(.active, context: run).id)
    }

    func testRunTemplatesUsePaceOnlyWithAThreshold() throws {
        let plain = WorkoutTemplates.all(context: StepContext(sport: .run))
        let reps = try XCTUnwrap(plain.first { $0.id == "run-400" })
        XCTAssertEqual(reps.name, "6 \u{00D7} 400 m")
        XCTAssertEqual(reps.intensity, .high)
        XCTAssertEqual(StepTree.unrolledCount(reps.nodes), 14)
        XCTAssertNil(StepTree.allSteps(reps.nodes)[1].target)

        let th = ThresholdSnapshot(ftp: nil, runThresholdMps: 4.0, swimCssMps: nil, rowThresholdW: nil, lthr: nil, hrMax: nil, hrRest: nil, weightKg: nil)
        let paced = WorkoutTemplates.all(context: StepContext(sport: .run, units: .metric, thresholds: th))
        let rep = StepTree.allSteps(try XCTUnwrap(paced.first { $0.id == "run-400" }).nodes)[1]
        let t = try XCTUnwrap(rep.target)
        XCTAssertEqual(t.type, .pace)
        // whole seconds per km: 1000 / speed is an integer
        XCTAssertEqual((1000 / t.lowMps!).rounded(), 1000 / t.lowMps!, accuracy: 1e-9)
        XCTAssertGreaterThan(t.highMps!, 4.0, "400 m reps are faster than threshold")

        for sport in [Sport.bike, .swim, .row, .strength] {
            let all = WorkoutTemplates.all(context: StepContext(sport: sport))
            XCTAssertFalse(all.isEmpty, "\(sport) has templates")
            XCTAssertTrue(all.allSatisfy { StepsDraft(nodes: $0.nodes).errors.isEmpty })
        }
        XCTAssertTrue(WorkoutTemplates.all(context: StepContext(sport: .yoga)).isEmpty)
    }

    func testTargetDefaults() throws {
        let ctx = StepContext(sport: .run)
        XCTAssertNil(StepTargets.make(.none, level: 1, context: ctx))
        XCTAssertEqual(StepTargets.make(.hrZone, level: 0.65, context: ctx)?.zone, 2)
        XCTAssertEqual(StepTargets.make(.hrZone, level: 1.0, context: ctx)?.zone, 4)
        let rpe = try XCTUnwrap(StepTargets.make(.rpe, level: 1.0, context: ctx))
        XCTAssertEqual(rpe.low, 7)
        XCTAssertEqual(rpe.high, 8)
        XCTAssertEqual(StepTargets.make(.powerW, level: 1.0, context: StepContext(sport: .bike))?.low, 245)
        XCTAssertEqual(TargetKind.kinds(for: .run).first, TargetKind.none)
        XCTAssertEqual(TargetKind.kinds(for: .run).last, .rpe, "RPE is offered, never first")
        XCTAssertEqual(TargetKind(Target(type: .open)), TargetKind.none)
        XCTAssertEqual(TargetKind(Target(type: .hrZone, zone: 3)), .hrZone)
    }

    func testPaceMath() {
        XCTAssertEqual(PaceMath.seconds(4.0, sport: .run, units: .metric), 250)
        XCTAssertEqual(PaceMath.mps(250, sport: .run, units: .metric), 4.0, accuracy: 1e-9)
        XCTAssertEqual(PaceMath.seconds(1000 / 250.0, sport: .run, units: .imperial), 402)
        XCTAssertEqual(PaceMath.seconds(1.0, sport: .swim, units: .metric), 100, "/100m")
        XCTAssertEqual(PaceMath.clock(245), "4:05")
        XCTAssertEqual(PaceMath.seconds(0, sport: .run, units: .metric), 0)
    }

    // MARK: Totals and copy

    func testSummary() {
        let ctx = StepContext(sport: .run)
        var nodes = [s("wu", .warmup, sec: 600), r("R", 4, .step(id: "a", role: .active, measure: .distance(400)), s("b", .recovery, sec: 90))]
        var sum = StepsSummary.make(nodes, sport: .run)
        XCTAssertEqual(sum.stepCount, 9)
        XCTAssertNil(sum.distanceM, "the warm-up has no pace, so the distance is unknown")
        XCTAssertTrue(sum.isEstimate)
        XCTAssertEqual(sum.totalSec, 600 + 4 * (400 / 3.3 + 90), accuracy: 0.5)
        XCTAssertEqual(sum.workSec, 4 * (400 / 3.3), accuracy: 0.5, "only the active reps count as work")

        // with paces everywhere the distance follows
        let pace = StepTargets.pace(fastMps: 4, slowMps: 4, context: ctx)
        nodes = [StructureNode(kind: .step, id: "x", role: .active, measure: .time(1000), target: pace), .step(id: "y", role: .active, measure: .distance(400))]
        sum = StepsSummary.make(nodes, sport: .run)
        XCTAssertEqual(sum.distanceM ?? 0, 4400, accuracy: 0.5)

        let gym = WorkoutTemplates.all(context: StepContext(sport: .strength))[0].nodes
        sum = StepsSummary.make(gym, sport: .strength)
        XCTAssertEqual(sum.exerciseCount, 4)
        XCTAssertEqual(sum.setCount, 14)
        XCTAssertNil(sum.distanceM)
    }

    func testRowCopy() {
        var n = s("a", sec: 90)
        n.target = Target(type: .hrZone, zone: 2)
        var row = StepEditorRow.step(n, sport: .run, units: .metric)
        XCTAssertEqual(row.title, "Run")
        XCTAssertEqual(row.amount, "1:30")
        XCTAssertEqual(row.detail, "HR Z2")
        n.label = "Strides"
        n.cue = "tall"
        row = StepEditorRow.step(n, sport: .run, units: .metric)
        XCTAssertEqual(row.title, "Strides")
        XCTAssertEqual(row.accessibilityLabel, "Strides, 1:30, HR Z2" + Format.dot + "tall, Run")
        let header = StepEditorRow.repeatHeader(sample[1], sport: .run)
        XCTAssertEqual(header.title, "Repeat")
        XCTAssertEqual(header.amount, "10\u{202F}min")
        XCTAssertEqual(StepEditorRow.step(StepPresets.node(.exercise, context: StepContext(sport: .strength)), sport: .strength, units: .metric).title, "Exercise")
    }

    func testStepFormat() {
        XCTAssertEqual(StepFormat.time(20), "20\u{202F}s")
        XCTAssertEqual(StepFormat.time(90), "1:30")
        XCTAssertEqual(StepFormat.time(900), "15\u{202F}min")
        XCTAssertEqual(StepFormat.time(3600), "1\u{202F}h")
        XCTAssertEqual(StepFormat.time(4500), "1\u{202F}h 15\u{202F}min")
        XCTAssertEqual(StepFormat.time(3725), "1:02:05")
    }

    // MARK: Step sheet

    func testMeasureConversionsRoundNicely() {
        let ctx = StepContext(sport: .run)
        var n = StructureNode.step(id: "a", role: .active, measure: .time(300))
        n.target = StepTargets.pace(fastMps: 4, slowMps: 4, context: ctx)
        let d = StepEdit.setMeasure(n, to: .distance, context: ctx)
        XCTAssertEqual(d.measure, .distance(1200), "5 min at 4:10/km ≈ 1.2 km")
        XCTAssertEqual(StepEdit.setMeasure(d, to: .time, context: ctx).measure, .time(300))
        XCTAssertEqual(StepEdit.setMeasure(n, to: .lapButton, context: ctx).measure, .lapButton)
        XCTAssertEqual(StepEdit.setMeasure(n, to: .time, context: ctx), n, "same kind: unchanged")
        let swim = StepEdit.setMeasure(.step(id: "b", role: .active, measure: .time(100)), to: .distance, context: StepContext(sport: .swim))
        XCTAssertEqual(swim.measure, .distance(125), "swim distances snap to 25 m")
    }

    func testTargetKindSwitchKeepsTheLevel() {
        let ctx = StepContext(sport: .bike)
        var n = StructureNode.step(id: "a", role: .recovery, measure: .time(300))
        n.target = Target(type: .powerPct, low: 105, high: 110)
        let z = StepEdit.setTarget(n, to: .hrZone, context: ctx)
        XCTAssertEqual(z.target?.zone, 5, "a hard interval stays hard")
        XCTAssertNil(StepEdit.setTarget(n, to: .none, context: ctx).target)
        XCTAssertEqual(StepEdit.setTarget(n, to: .powerPct, context: ctx), n)
    }

    func testStrengthEdits() {
        var n = StepPresets.node(.exercise, context: StepContext(sport: .strength))
        n = StepEdit.setStrength(n) { $0.reps = 5; $0.sets = 0; $0.weightKg = 100 }
        XCTAssertEqual(n.strength?.sets, 1)
        XCTAssertEqual(n.measure, .reps(5))
        n = StepEdit.setStrength(n) { $0.reps = nil; $0.durationSec = 45 }
        XCTAssertEqual(n.measure, .time(45))
        let done = StepEdit.finalized(n)
        XCTAssertEqual(done.strength?.exercise, "Exercise", "an unnamed exercise gets a name")
        var labelled = s("a")
        labelled.label = "  "
        labelled.cue = " relax "
        XCTAssertNil(StepEdit.finalized(labelled).label)
        XCTAssertEqual(StepEdit.finalized(labelled).cue, "relax")
    }

    func testNewWorkoutWithSteps() throws {
        var d = NewWorkoutDraft(date: "2026-12-14")
        XCTAssertEqual(d.input().plannedDurationSec, 2700)
        XCTAssertNil(d.input().structure)
        let t = WorkoutTemplates.all(context: StepContext(sport: .run))[0]
        d.steps.replaceAll(t.nodes)
        d.description = " Track session "
        let input = d.input()
        XCTAssertNil(input.plannedDurationSec, "the server totals the steps")
        XCTAssertEqual(input.structure?.steps, t.nodes)
        XCTAssertEqual(input.description, "Track session")
        XCTAssertNil(input.preNote)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONCoding.encode(input)) as? [String: Any])
        XCTAssertNotNil(json["structure"])
        XCTAssertNil(json["plannedDurationSec"])
    }
}
