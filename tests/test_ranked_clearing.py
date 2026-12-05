import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from floormind.api import create_app
from floormind.fixtures import render_evidence
from floormind.replay_policy import ReplayReadinessPolicy


@pytest.fixture
def service(tmp_path):
    clock = lambda: datetime(2026, 12, 5, 4, tzinfo=UTC)
    root = tmp_path / "evidence"
    with TestClient(create_app(tmp_path / "state.sqlite3", clock=clock, evidence_root=root)) as client:
        yield Service(client, root)


class Service:
    def __init__(self, client, evidence_root):
        self.client = client
        self.evidence_root = evidence_root
        self.session_id = None

    def start(self, **fields):
        defaults = {"venue_id": "venue_oshxona", "mode": "fixture", "label": "F1 test",
                    "initial_dispatch_hold": True}
        self.session_id = self.write("/sessions", expected=201, **{**defaults, **fields})["session_id"]

    def write(self, path, expected=200, **fields):
        scope = {"session_id": self.session_id} if self.session_id else {}
        response = self.client.post(path, json={"command_id": f"cmd_{uuid4().hex}", **scope, **fields})
        assert response.status_code == expected, response.json()
        return response.json()

    def state(self):
        return self.client.get("/state").json()

    def deps(self, *tables):
        state = self.state()
        return {**state["stamps"], "table_rev": {
            table["table_id"]: table["table_rev"] for table in state["tables"]
            if table["table_id"] in tables
        }}

    def evidence(self, table_id, video_time, *, source_kind="fixture_script"):
        venue = self.client.get("/venue").json()
        evidence_id = f"evd_{uuid4().hex[:16]}"
        fields = {
            "evidence_id": evidence_id, "table_id": table_id, "video_time_s": video_time,
            "camera_id": "cam_oshxona_1", "segment_id": "seg_1",
            "frame_index": int(video_time * 30), "source_kind": source_kind,
        }
        files = render_evidence(self.evidence_root, "test", self.session_id, venue, fields)
        actor, provenance = ("perception", "observed") if source_kind == "camera_real" else ("fixture", "simulation")
        self.write("/evidence", actor=actor, provenance=provenance, files=files, **fields)
        return evidence_id

    def table(self, table_id, video_time, readiness, *, reason=None, evidence_id=None):
        evidence_id = evidence_id or self.evidence(table_id, video_time)
        self.write("/observations", actor="fixture", provenance="simulation", kind="table_observation",
                   table_id=table_id, video_time_s=video_time, evidence_id=evidence_id,
                   occupancy="vacant", occupant_count=0, readiness=readiness, confidence=0.9,
                   reason=reason or {"ready": "tabletop_clear", "unknown": "dishes_unsure",
                                     "needs_clearing": "dishes_detected"}[readiness],
                   timings={}, detections={})
        return evidence_id

    def decision(self, decision_id, depends_on, *, kind="hold", choice="propose_clear_table",
                 reason="Needs a reset", evidence_ids=(), **fields):
        return self.write("/decisions", decision_id=decision_id, kind=kind, choice=choice,
                          reason=reason, evidence_ids=list(evidence_ids), depends_on=depends_on,
                          model_output={}, inputs_digest="sha256:" + "0"*64,
                          **{"decided_at": "2026-12-05T04:00:00Z", "status": "ok", **fields})

    def propose(self, table_id, evidence_id, number, *, expected=200):
        incident_id = next(incident["incident_id"] for incident in self.state()["incidents"]
                           if incident["table_id"] == table_id and incident["status"] == "open")
        decision_id = f"dec_{number}"
        deps = self.deps(table_id)
        self.decision(decision_id, deps, incident_id=incident_id, evidence_ids=[evidence_id])
        return self.write("/actions", expected=expected, proposal_id=f"prop_{number}",
                          decision_id=decision_id, incident_id=incident_id, task_type="clear_table",
                          table_id=table_id, reason="Vacant table needs clearing",
                          evidence_ids=[evidence_id], expected_outcome={"readiness": "ready"}, depends_on=deps)

    def rank(self, candidates, decision_id, tables, *, choice="rank_pending", **fields):
        items = [
            {"candidate_id": candidate_id, "rank": idx, "reason": reason, "evidence_ids": [evidence_id]}
            for idx, (candidate_id, reason, evidence_id) in enumerate(candidates, 1)
        ]
        return self.decision(decision_id, self.deps(*tables), kind="ranking", choice=choice,
                             reason=items[0]["reason"] if items else "No pending work",
                             evidence_ids=[evidence_id for _, _, evidence_id in candidates],
                             **{"candidate_ids": [candidate_id for candidate_id, _, _ in candidates],
                                "items": items, **fields})

    def verify(self, candidate_id, table_id, evidence_id, number, *, origin="test_harness", **fields):
        return self.write(f"/candidates/{candidate_id}/verification",
                          verification_id=f"vrf_{number}", verdict="supported", origin=origin,
                          verifier_id="test", checked_evidence_ids=[evidence_id],
                          checked_table_rev=self.deps(table_id)["table_rev"][table_id],
                          checked_at="2026-12-05T04:00:00Z", notes="Test verdict", **fields)

    def assign(self, candidate_id, decision_id, depends_on, *, staff_id="stf_aisha", expected=200):
        return self.write(f"/candidates/{candidate_id}/assign", expected=expected, staff_id=staff_id,
                          decision_id=decision_id, depends_on=depends_on)


def test_party_of_four_reranks_held_clearing_then_release_allows_one_assignment(service):
    service.start()
    service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
    ev_01 = service.table("tbl_01", 4, "needs_clearing")
    ev_02 = service.table("tbl_02", 5, "needs_clearing")
    cnd_01 = service.propose("tbl_01", ev_01, 1)["candidate_id"]
    cnd_02 = service.propose("tbl_02", ev_02, 2)["candidate_id"]
    service.verify(cnd_01, "tbl_01", ev_01, 1)
    service.verify(cnd_02, "tbl_02", ev_02, 2)

    pending = [(cnd_01, "Older clearing work", ev_01), (cnd_02, "Newer clearing work", ev_02)]
    assert service.rank(pending, "dec_first", ("tbl_01", "tbl_02"))["ranking_published"]
    assert service.state()["ranking"]["candidate_ids"] == [cnd_01, cnd_02]
    assert service.assign(cnd_01, "dec_first", service.deps("tbl_01", "tbl_02"),
                          expected=422)["reasons"] == ["dispatch_held"]

    service.write("/host/parties", size=4, status="waiting", source="host")
    assert service.state()["ranking"]["status"] == "stale"
    reranked = [(cnd_02, "Waiting party needs the four-top", ev_02), pending[0]]
    tables = ("tbl_01", "tbl_02", "tbl_03")
    assert service.rank(reranked, "dec_second", tables)["ranking_published"]
    ranking = service.state()["ranking"]
    assert ranking["candidate_ids"] == [cnd_02, cnd_01]
    assert ranking["items"][0] == {
        "candidate_id": cnd_02, "rank": 1, "reason": "Waiting party needs the four-top", "evidence_ids": [ev_02],
    }

    service.write("/dispatch/hold", hold=False, reason="Release")
    assert service.state()["ranking"] == ranking
    assert service.state()["tasks"] == []
    committed = service.assign(cnd_02, "dec_second", ranking["depends_on"])
    assert committed["result"] == "assigned"
    state = service.state()
    assert [task["task_id"] for task in state["tasks"]] == [committed["task_id"]]
    assert state["tasks"][0]["candidate_id"] == cnd_02
    assert state["tasks"][0]["verification"]["provenance"] == "simulation"
    assert state["ranking"]["status"] == "stale"


def test_f1_and_f1b_run_the_matched_world_and_compare_clearing_orders(service):
    from floormind.ranked_demo import run_ranked_fixture

    runs = []
    for fixture in ("f1", "f1b"):
        run = run_ranked_fixture(service.client, fixture, evidence_root=service.evidence_root)
        service.session_id = run.session_id
        state = service.state()
        history = service.client.get("/events", params={"session_id": run.session_id, "limit": 100}).json()["events"]
        after = history[-1]["cursor"]
        history += service.client.get("/events", params={"session_id": run.session_id, "after": after}).json()["events"]
        rankings = [event["payload"] for event in history
                    if event["type"] == "decision_recorded" and event["payload"]["ranking_published"]]
        tables = {candidate["candidate_id"]: candidate["table_id"] for candidate in state["candidates"]}
        assert [tables[item["candidate_id"]] for item in rankings[0]["items"]] == ["tbl_01", "tbl_02"]
        contextual_order = [tables[item["candidate_id"]] for item in rankings[1]["items"]]
        assigned = [event["payload"] for event in history if event["type"] == "task_assigned"]
        assert [task["assignee_staff_id"] for task in assigned] == ["stf_aisha", "stf_ben"]
        assert assigned[0]["table_id"] == contextual_order[0]
        assert assigned[1]["table_id"] == contextual_order[1]
        assert all(staff["eligible_for_new_task"] for staff in state["staff"])
        first = state["tasks"][0]
        assert first["assignee_staff_id"] == "stf_aisha"
        by_table = {task["table_id"]: task for task in state["tasks"]}
        assert by_table["tbl_01"]["status"] == "unresolved"
        assert by_table["tbl_01"]["physical_outcome"]["provenance"] == "simulation"
        unresolved, = [event for event in history if event["type"] == "task_unresolved"]
        assert unresolved["provenance"] == "simulation"
        assert unresolved["payload"]["physical_outcome"] == by_table["tbl_01"]["physical_outcome"]
        assert by_table["tbl_02"]["status"] == "resolved"
        assert by_table["tbl_02"]["physical_outcome"]["provenance"] == "simulation"
        assert state["ranking"]["candidate_ids"] == []
        runs.append((run, contextual_order, state))

    f1, f1_order, f1_state = runs[0]
    f1b, f1b_order, f1b_state = runs[1]
    assert f1_order == ["tbl_02", "tbl_01"]
    assert f1b_order == ["tbl_01", "tbl_02"]
    assert f1.session_id != f1b.session_id
    for left, right in zip(f1.steps, f1b.steps, strict=True):
        if left["body"].get("table_id") == "tbl_03" and left["body"].get("kind") == "table_observation":
            assert (left["body"]["readiness"], right["body"]["readiness"]) == ("unknown", "ready")
            assert {**left["body"], "readiness": "ready", "reason": "tabletop_clear"} == right["body"]
        else:
            assert left == right
    assert [table["capacity"] for table in f1_state["tables"]] == [2, 4, 4, 2]
    assert [table["occupancy"] for table in f1_state["tables"]] == [
        table["occupancy"] for table in f1b_state["tables"]
    ]


def test_invalid_and_late_rankings_leave_the_last_valid_order_inspectable(service):
    service.start()
    evidence = service.table("tbl_01", 1, "needs_clearing")
    candidate = service.propose("tbl_01", evidence, 1)["candidate_id"]
    ordering = [(candidate, "First clearing job", evidence)]
    service.rank(ordering, "dec_valid", ("tbl_01",))
    ranking = service.state()["ranking"]

    assert not service.rank(ordering, "dec_failed", ("tbl_01",), status="failed")["ranking_published"]
    assert not service.rank(ordering, "dec_bad_time", ("tbl_01",), decided_at=None)["ranking_published"]
    assert not service.rank(ordering * 2, "dec_repeated", ("tbl_01",))["ranking_published"]
    assert service.state()["ranking"] == ranking

    stale = ranking["depends_on"]
    service.write("/host/parties", source="host", size=4, status="waiting")
    assert not service.decision(
        "dec_late", stale, kind="ranking", choice="rank_pending", evidence_ids=[evidence],
        candidate_ids=[candidate], items=ranking["items"],
    )["ranking_published"]
    state = service.state()
    assert [(item["decision_id"], item["status"]) for item in state["decisions"][-4:]] == [
        ("dec_failed", "failed"), ("dec_bad_time", "invalid"), ("dec_repeated", "invalid"), ("dec_late", "late"),
    ]
    assert state["ranking"] == {**ranking, "status": "stale"}
    assert not state["tasks"]


@pytest.mark.parametrize("choice", ["check_readiness", "wait"])
def test_unrelated_ranking_choices_cannot_replace_order_or_assign_work(service, choice):
    service.start(initial_dispatch_hold=False)
    service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
    evidence = service.table("tbl_01", 1, "needs_clearing")
    candidate = service.propose("tbl_01", evidence, 1)["candidate_id"]
    service.verify(candidate, "tbl_01", evidence, 1)
    order = [(candidate, "Clear the two-top", evidence)]
    assert service.rank(order, "dec_valid", ("tbl_01",), choice="assign_top")["ranking_published"]
    ranking = service.state()["ranking"]

    result = service.rank(order, "dec_wrong_choice", ("tbl_01",), choice=choice)
    assert (result["decision_id"], result["recorded"], result["ranking_published"]) == (
        "dec_wrong_choice", True, False,
    )
    assert service.assign(candidate, "dec_wrong_choice", ranking["depends_on"],
                          expected=422)["reasons"] == ["stale_decision"]
    state = service.state()
    assert state["ranking"] == ranking
    assert not state["tasks"]
    decision = next(item for item in state["decisions"] if item["decision_id"] == "dec_wrong_choice")
    assert (decision["choice"], decision["status"]) == (choice, "invalid")


def test_clearing_outcome_can_use_still_fresh_ready_evidence_after_same_state_refresh(service):
    service.start()
    service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
    dirty = service.table("tbl_01", 1, "needs_clearing")
    candidate = service.propose("tbl_01", dirty, 1)["candidate_id"]
    service.verify(candidate, "tbl_01", dirty, 1)
    service.rank([(candidate, "Clear the two-top", dirty)], "dec_assign", ("tbl_01",))
    service.write("/dispatch/hold", hold=False, reason="Release")
    task = service.assign(candidate, "dec_assign", service.deps("tbl_01"))["task_id"]
    service.write(f"/tasks/{task}/ack", staff_id="stf_aisha")
    assert service.state()["tables"][0]["operational_status"] == "clearing_underway"
    service.write(f"/tasks/{task}/report-done", staff_id="stf_aisha", outcome="done")
    assert service.state()["staff"][0]["eligible_for_new_task"]
    assert service.propose("tbl_01", dirty, 2, expected=422)["reasons"] == ["duplicate_task"]

    ready = service.table("tbl_01", 3, "ready")
    wrong_table = service.table("tbl_02", 3, "ready")
    service.table("tbl_01", 4, "ready")
    for unsuitable in (dirty, wrong_table):
        rejected = service.write(f"/tasks/{task}/resolve", evidence_id=unsuitable, expected=422)
        assert rejected["reasons"] == ["evidence_not_current"]
    result = service.write(f"/tasks/{task}/resolve", evidence_id=ready)
    assert result["status"] == "resolved"
    assert result["physical_outcome"]["evidence_id"] == ready
    assert result["physical_outcome"]["provenance"] == "simulation"


@pytest.mark.parametrize("newer_ready_frame", [False, True])
def test_late_repeat_heartbeat_disqualifies_a_ready_frame_from_resolution(service, newer_ready_frame):
    service.start(initial_dispatch_hold=False)
    service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
    dirty = service.table("tbl_01", 1, "needs_clearing")
    heartbeat = {"kind": "heartbeat", "actor": "fixture", "provenance": "simulation",
                 "segment_id": "seg_1", "playback": "playing", "playback_speed": 1, "frame_hash": "masked-frame"}
    service.write("/observations", frame_index=30, video_time_s=1, **heartbeat)
    candidate = service.propose("tbl_01", dirty, 1)["candidate_id"]
    service.verify(candidate, "tbl_01", dirty, 1)
    service.rank([(candidate, "Clear the two-top", dirty)], "dec_assign", ("tbl_01",))
    task = service.assign(candidate, "dec_assign", service.deps("tbl_01"))["task_id"]
    service.write(f"/tasks/{task}/report-done", staff_id="stf_aisha", outcome="done")
    service.table("tbl_02", 2, "ready")
    unaffected = service.state()["tables"][1]

    repeated = service.table("tbl_01", 3, "ready")
    if newer_ready_frame:
        fresh = service.table("tbl_01", 4, "ready")
    service.write("/observations", frame_index=90, video_time_s=3, **heartbeat)

    rejected = service.write(f"/tasks/{task}/resolve", evidence_id=repeated, expected=422)
    assert rejected["reasons"] == ["evidence_not_current"]
    state = service.state()
    assert state["tasks"][0]["status"] == "reported_done"
    assert state["tables"][1] == unaffected
    if newer_ready_frame:
        assert (state["tables"][0]["readiness"], state["tables"][0]["evidence_id"]) == ("ready", fresh)
    else:
        assert (state["tables"][0]["readiness"], state["tables"][0]["stale"]) == ("unknown", True)
        fresh = service.table("tbl_01", 4, "ready")
    assert service.write(f"/tasks/{task}/resolve", evidence_id=fresh)["status"] == "resolved"


@pytest.mark.parametrize("heartbeat_times", [(2, 3), (3, 2)])
def test_late_heartbeats_disqualify_only_the_later_matching_frame(service, heartbeat_times):
    service.start(initial_dispatch_hold=False)
    service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
    dirty = service.table("tbl_01", 1, "needs_clearing")
    candidate = service.propose("tbl_01", dirty, 1)["candidate_id"]
    service.verify(candidate, "tbl_01", dirty, 1)
    service.rank([(candidate, "Clear the two-top", dirty)], "dec_assign", ("tbl_01",))
    task = service.assign(candidate, "dec_assign", service.deps("tbl_01"))["task_id"]
    service.write(f"/tasks/{task}/report-done", staff_id="stf_aisha", outcome="done")

    service.table("tbl_02", 2, "ready")
    earlier_table = service.state()["tables"][1]
    repeated = service.table("tbl_01", 3, "ready")

    heartbeat = {"kind": "heartbeat", "actor": "fixture", "provenance": "simulation",
                 "segment_id": "seg_1", "playback": "playing", "playback_speed": 1, "frame_hash": "masked-frame"}
    for video_time in heartbeat_times:
        service.write("/observations", frame_index=video_time * 30, video_time_s=video_time, **heartbeat)

    rejection = service.write(f"/tasks/{task}/resolve", evidence_id=repeated, expected=422)
    assert rejection["reasons"] == ["evidence_not_current"]
    state = service.state()
    assert state["tasks"][0]["status"] == "reported_done"
    assert (state["tables"][0]["readiness"], state["tables"][0]["stale"]) == ("unknown", True)
    assert state["tables"][1] == earlier_table

    fresh = service.table("tbl_01", 4, "ready")
    assert service.write(f"/tasks/{task}/resolve", evidence_id=fresh)["status"] == "resolved"


def test_verifier_cannot_rebind_a_preexisting_ready_frame_to_needs_clearing(service):
    service.start()
    old_ready = service.table("tbl_01", 1, "ready")
    dirty = service.table("tbl_01", 2, "needs_clearing")
    candidate = service.propose("tbl_01", dirty, 1)["candidate_id"]
    verdict = service.verify(candidate, "tbl_01", old_ready, 1, expected=422)
    assert verdict["reasons"] == ["evidence_not_current"]
    assert service.state()["candidates"][0]["verification"] is None


def two_candidates(service):
    service.start(initial_dispatch_hold=False)
    service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
    first = service.table("tbl_01", 1, "needs_clearing")
    second = service.table("tbl_02", 2, "needs_clearing")
    return service.propose("tbl_01", first, 1)["candidate_id"], service.propose("tbl_02", second, 2)["candidate_id"], first, second


def test_concurrent_assignments_cannot_double_book_one_server(service):
    first, second, first_evidence, second_evidence = two_candidates(service)
    service.verify(first, "tbl_01", first_evidence, 1)
    service.verify(second, "tbl_02", second_evidence, 2)
    service.rank([(first, "Older work", first_evidence), (second, "Second job", second_evidence)],
                 "dec_assign", ("tbl_01", "tbl_02"))
    depends_on = service.deps("tbl_01", "tbl_02")
    ready = Barrier(2)

    def race(candidate):
        ready.wait(timeout=5)
        return service.client.post(f"/candidates/{candidate}/assign", json={
            "session_id": service.session_id, "command_id": f"cmd_race_{candidate}",
            "staff_id": "stf_aisha", "decision_id": "dec_assign", "depends_on": depends_on,
        })

    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = sorted(workers.map(race, (first, second)), key=lambda response: response.status_code)
    assert [response.status_code for response in responses] == [200, 422]
    assert responses[1].json()["reasons"] == ["staff_busy"]
    assert len(service.state()["tasks"]) == 1


def test_refresh_preserves_a_current_verdict_but_never_renews_the_checked_frame(service):
    first, second, first_evidence, second_evidence = two_candidates(service)
    ranking = [(first, "Older work", first_evidence), (second, "Second job", second_evidence)]
    service.rank(ranking, "dec_unverified", ("tbl_01", "tbl_02"))
    assert service.assign(first, "dec_unverified", service.deps("tbl_01", "tbl_02"),
                          expected=422)["reasons"] == ["verification_required"]

    service.verify(first, "tbl_01", first_evidence, 1)
    service.verify(second, "tbl_02", second_evidence, 2)
    service.rank(ranking, "dec_verified", ("tbl_01", "tbl_02"))
    depends_on = service.deps("tbl_01", "tbl_02")
    service.table("tbl_01", 15, "needs_clearing")
    service.table("tbl_02", 15, "needs_clearing")
    assert service.deps("tbl_01", "tbl_02") == depends_on
    result = service.assign(first, "dec_verified", depends_on)
    assert result["result"] == "assigned"

    service.table("tbl_02", 18, "needs_clearing")
    service.rank([ranking[1]], "dec_expired_proof", ("tbl_02",))
    assert service.assign(second, "dec_expired_proof", service.deps("tbl_02"),
                          expected=422)["reasons"] == ["verification_required"]
    waiting = service.state()["candidates"][1]
    assert (waiting["status"], waiting["hold_reason"]) == ("pending", "verification_required")
    assert waiting["verification"]["checked_evidence_ids"] == [second_evidence]


@pytest.mark.parametrize("next_time, next_reason", [
    (15, "dishes_detected"), (20, "dishes_detected"), (15, "tabletop_blocked"),
])
def test_crop_free_refresh_preserves_only_still_usable_clearing_proof(service, next_time, next_reason):
    service.start(initial_dispatch_hold=False)
    service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
    evidence = service.table("tbl_01", 4, "needs_clearing")
    candidate = service.propose("tbl_01", evidence, 1)["candidate_id"]
    service.verify(candidate, "tbl_01", evidence, 1)
    service.rank([(candidate, "Vacant table needs clearing", evidence)], "dec_rank", ("tbl_01",))
    deps = service.deps("tbl_01")
    response = service.write(
        "/observations", actor="fixture", provenance="simulation", kind="table_observation",
        table_id="tbl_01", video_time_s=next_time, frame_index=next_time * 30, occupancy="vacant",
        occupant_count=0, readiness="needs_clearing", reason=next_reason, confidence=0.9,
    )
    state = service.state()
    table = state["tables"][0]
    assert table["last_reliable_video_s"] == next_time
    if next_reason == "tabletop_blocked":
        assert (table["readiness"], table["evidence_id"]) == ("unknown", None)
    else:
        assert response["result"] == "refreshed"
        assert table["evidence_id"] == evidence
        assert table["evidence_crop_url"] == f"/evidence/{evidence}/crop.jpg"
    events = service.client.get("/events", params={"session_id": service.session_id}).json()["events"]
    assert not any(event["type"] == "table_evidence_refreshed" for event in events)
    if next_time == 15 and next_reason == "dishes_detected":
        assert (state["ranking"]["status"], state["candidates"][0]["hold_reason"]) == ("current", None)
        assert service.assign(candidate, "dec_rank", deps)["result"] == "assigned"
        assert service.state()["tasks"][0]["evidence_ids"] == [evidence]
    else:
        assert (state["ranking"]["status"], state["candidates"][0]["status"]) == ("stale", "cancelled")
        assert service.assign(candidate, "dec_rank", deps, expected=422)["reasons"] == ["not_pending"]


def test_party_correction_and_ready_alternative_invalidate_but_unrelated_tables_do_not(service):
    first, second, first_evidence, second_evidence = two_candidates(service)
    service.verify(first, "tbl_01", first_evidence, 1)
    service.verify(second, "tbl_02", second_evidence, 2)
    service.table("tbl_03", 3, "unknown")
    party = service.write("/host/parties", size=2, status="waiting", source="host")
    both = [(second, "Choose four-top", second_evidence), (first, "Choose two-top", first_evidence)]
    service.rank(both, "dec_party_of_two", ("tbl_01", "tbl_02", "tbl_03", "tbl_04"))
    old_stamps = service.state()["ranking"]["depends_on"]
    service.write("/host/parties", size=2, status="waiting", source="host", party_id=party["party_id"])
    assert service.state()["ranking"]["status"] == "current"

    service.write("/host/parties", size=4, status="waiting", source="host", party_id=party["party_id"])
    assert service.state()["ranking"]["status"] == "stale"
    assert service.assign(second, "dec_party_of_two", old_stamps, expected=422)["reasons"] == ["stale_decision"]
    current = ("tbl_01", "tbl_02", "tbl_03")
    assert service.rank(both, "dec_party_of_four", current)["ranking_published"]
    before_alt = service.state()["ranking"]
    service.table("tbl_04", 4, "ready")
    assert service.state()["ranking"] == before_alt

    service.table("tbl_03", 5, "ready")
    assert service.state()["ranking"]["status"] == "stale"
    assert service.assign(second, "dec_party_of_four", before_alt["depends_on"],
                          expected=422)["reasons"] == ["stale_decision"]
    assert service.rank(both[::-1], "dec_ready_alt", current)["ranking_published"]
    assert service.assign(first, "dec_ready_alt", service.deps(*current))["result"] == "assigned"


def test_obsolete_pending_clearing_cancels_and_fixture_verification_is_refused_in_replay(service):
    service.start(initial_dispatch_hold=False)
    evidence = service.table("tbl_01", 1, "needs_clearing")
    candidate = service.propose("tbl_01", evidence, 1)["candidate_id"]
    service.verify(candidate, "tbl_01", evidence, 1)
    service.rank([(candidate, "Clear the two-top", evidence)], "dec_assign", ("tbl_01",))
    previous = service.state()["ranking"]["depends_on"]
    service.table("tbl_01", 2, "ready")
    state = service.state()
    assert state["candidates"][0]["status"] == "cancelled"
    assert not state["tables"][0]["open_candidate_ids"]
    assert state["ranking"]["status"] == "stale"
    assert service.assign(candidate, "dec_assign", previous, expected=422)["reasons"] == ["not_pending"]
    assert not service.state()["tasks"]

    service.start(mode="replay", replay_id="oshxona_202812")
    rejected = service.verify(candidate, "tbl_01", evidence, 2, expected=422)
    assert rejected["reasons"] == ["simulation_not_allowed"]
    assert not service.state()["tasks"]


def test_part_c_proposal_and_matching_order_publish_canonical_records(service):
    service.start()
    first_image = service.table("tbl_01", 1, "needs_clearing")
    second_image = service.table("tbl_02", 2, "needs_clearing")
    deps = service.deps("tbl_01", "tbl_02")
    service.decision("dec_original_proposal", deps, choice="propose", evidence_ids=[first_image])
    proposal = dict(proposal_id="prp_original_proposal", decision_id="dec_original_proposal",
                    task_type="clear_table", table_id="tbl_01", reason="Needs a reset",
                    evidence_ids=[first_image], expected_outcome={"readiness": "ready"}, depends_on=deps)
    first = service.write("/actions", **proposal)
    assert service.write("/actions", **proposal) == first
    second = service.propose("tbl_02", second_image, 2)
    cnd_01, cnd_02 = first["candidate_id"], second["candidate_id"]
    items = [(cnd_02, "Party needs a four-top", second_image), (cnd_01, "Two-top", first_image)]
    choice = f"order:{cnd_02},{cnd_01}"

    assert service.rank(items, "dec_original_order", ("tbl_01", "tbl_02"), choice=choice)["ranking_published"]
    ranked = service.state()["ranking"]
    assert ranked["candidate_ids"] == [cnd_02, cnd_01]
    assert not service.rank(items, "dec_wrong_order", ("tbl_01", "tbl_02"),
                            choice=f"order:{cnd_01},{cnd_02}")["ranking_published"]
    assert service.state()["ranking"] == ranked
    events = service.client.get("/events", params={"session_id": service.session_id}).json()["events"]
    decisions = {event["payload"]["decision_id"]: event["payload"]
                 for event in events if event["type"] == "decision_recorded"}
    assert decisions["dec_original_proposal"]["choice"] == "propose_clear_table"
    assert decisions["dec_original_order"]["choice"] == "rank_pending"
    assert decisions["dec_original_order"]["submitted_choice"] == choice


def test_readiness_only_replay_policy_keeps_clearing_unverified(tmp_path):
    venues = tmp_path / "venues"
    venues.mkdir()
    default_layout = Path(__file__).resolve().parents[1] / "venues" / "venue_oshxona.json"
    layout = json.loads(default_layout.read_text())
    layout["camera"]["readiness_mode"] = "detect"
    (venues / default_layout.name).write_text(json.dumps(layout))
    evidence_root = tmp_path / "evidence"
    with TestClient(create_app(tmp_path / "state.sqlite3", venues_dir=venues, evidence_root=evidence_root,
                               operation_policy=ReplayReadinessPolicy)) as client:
        service = Service(client, evidence_root)
        service.start(mode="replay", replay_id="oshxona_202812", initial_dispatch_hold=False)
        service.write("/staff/checkins", staff_id="stf_aisha", name="Aisha", role="server", status="in")
        evidence = service.evidence("tbl_02", 1, source_kind="camera_real")
        service.write("/observations", actor="perception", provenance="observed", kind="table_observation",
                      table_id="tbl_02", video_time_s=1, evidence_id=evidence, occupancy="vacant", occupant_count=0,
                      readiness="needs_clearing", confidence=0.95, reason="dishes_detected")
        candidate = service.propose("tbl_02", evidence, 1)["candidate_id"]
        assert service.verify(candidate, "tbl_02", evidence, 1, expected=422)["reasons"] == ["simulation_not_allowed"]
        assert service.verify(candidate, "tbl_02", evidence, 2, origin="independent_runtime",
                              expected=422)["reasons"] == ["verification_required"]
        service.rank([(candidate, "Needs a reset", evidence)], "dec_clear", ("tbl_02",))
        assert service.assign(candidate, "dec_clear", service.deps("tbl_02"),
                              expected=422)["reasons"] == ["verification_required"]
        state = service.state()
        assert state["ranking"]["candidate_ids"] == [candidate] and state["tasks"] == []
        assert state["candidates"][0]["hold_reason"] == "verification_required"
