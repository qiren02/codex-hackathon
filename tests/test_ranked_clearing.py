from datetime import UTC, datetime
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from floormind.api import create_app
from floormind.fixtures import render_evidence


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
        self.session_id = self.write("/sessions", expected=201, venue_id="venue_oshxona",
                                     mode="fixture", label="F1 test", initial_dispatch_hold=True,
                                     **fields)["session_id"]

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

    def evidence(self, table_id, video_time):
        venue = self.client.get("/venue").json()
        evidence_id = f"evd_{uuid4().hex[:16]}"
        fields = {
            "evidence_id": evidence_id, "table_id": table_id, "video_time_s": video_time,
            "camera_id": "cam_oshxona_1", "segment_id": "seg_1",
            "frame_index": int(video_time * 30), "source_kind": "fixture_script",
        }
        files = render_evidence(self.evidence_root, "test", self.session_id, venue, fields)
        self.write("/evidence", actor="fixture", provenance="simulation", files=files, **fields)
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
                          decided_at="2026-12-05T04:00:00Z", **{"status": "ok", **fields})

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

    def rank(self, candidates, decision_id, tables, **fields):
        items = [
            {"candidate_id": candidate_id, "rank": idx, "reason": reason, "evidence_ids": [evidence_id]}
            for idx, (candidate_id, reason, evidence_id) in enumerate(candidates, 1)
        ]
        return self.decision(decision_id, self.deps(*tables), kind="ranking", choice="rank_pending",
                             reason=items[0]["reason"] if items else "No pending work",
                             evidence_ids=[evidence_id for _, _, evidence_id in candidates],
                             **{"candidate_ids": [candidate_id for candidate_id, _, _ in candidates],
                                "items": items, **fields})

    def verify(self, candidate_id, table_id, evidence_id, number, **fields):
        return self.write(f"/candidates/{candidate_id}/verification",
                          verification_id=f"vrf_{number}", verdict="supported", origin="test_harness",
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
