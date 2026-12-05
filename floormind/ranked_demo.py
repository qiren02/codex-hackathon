"""Run the matched ranked-clearing fixture with a simulated Part C agent."""

import argparse
import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import httpx

from .fixtures import play_fixture


class RankedFixtureAgent:
    """Submit scripted decisions and verifier results through the same API as Part C."""

    def __init__(self, client):
        self.client = client

    def write(self, state, path, *, expected_status=200, **fields):
        response = self.client.post(path, json={
            "session_id": state["session_id"], "command_id": f"cmd_{uuid4().hex}", **fields,
        })
        if expected_status == 200:
            response.raise_for_status()
        elif response.status_code != expected_status:
            raise ValueError(f"Expected HTTP {expected_status} from {path}, got {response.status_code}")
        return response.json()

    def state(self):
        response = self.client.get("/state")
        response.raise_for_status()
        state = response.json()
        if state["mode"] != "fixture":
            raise ValueError("The ranked fixture agent requires a fixture session")
        return state

    def dependencies(self, state, tables):
        return {**state["stamps"], "table_rev": {table["table_id"]: table["table_rev"] for table in tables}}

    def decision(self, state, kind, choice, reason, evidence_ids, depends_on, **fields):
        decision_id = f"dec_{uuid4().hex}"
        facts = {
            "stamps": depends_on, "tables": state["tables"], "staff": state["staff"],
            "waiting_parties": state["waiting_parties"], "candidates": state["candidates"],
            "dispatch_hold": state["dispatch_hold"],
        }
        digest = hashlib.sha256(json.dumps(facts, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        self.write(state, "/decisions", decision_id=decision_id, kind=kind, choice=choice,
                   reason=reason, evidence_ids=evidence_ids, depends_on=depends_on, status="ok",
                   decided_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                   model_output={"source": "fixture_agent_stub", "choice": choice, **fields},
                   inputs_digest=f"sha256:{digest}", **fields)
        return decision_id

    def propose(self, state, table):
        incident = next(incident for incident in state["incidents"] if incident["kind"] == "table_attention"
                        and incident["table_id"] == table["table_id"] and incident["status"] == "open")
        evidence_ids = [table["evidence_id"]]
        depends_on = self.dependencies(state, [table])
        reason = "The simulated vacant table needs clearing"
        decision_id = self.decision(state, "hold", "propose_clear_table", reason, evidence_ids,
                                    depends_on, incident_id=incident["incident_id"])
        self.write(state, "/actions", proposal_id=f"prop_{uuid4().hex}", decision_id=decision_id,
                   incident_id=incident["incident_id"], task_type="clear_table", table_id=table["table_id"],
                   reason=reason, evidence_ids=evidence_ids, expected_outcome={"readiness": "ready"},
                   depends_on=depends_on)

    def verify_pending(self, state):
        tables = {table["table_id"]: table for table in state["tables"]}
        for candidate in state["candidates"]:
            if candidate["status"] != "pending":
                continue
            table = tables[candidate["table_id"]]
            self.write(state, f"/candidates/{candidate['candidate_id']}/verification",
                       verification_id=f"vrf_{uuid4().hex}", verdict="supported", origin="test_harness",
                       verifier_id="ranked_fixture", checked_evidence_ids=[table["evidence_id"]],
                       checked_table_rev=table["table_rev"],
                       checked_at=datetime.now(UTC).isoformat().replace("+00:00", "Z"),
                       notes="Simulated verdict from the fixture harness")
        return self.state()

    def rank(self, state):
        tables = {table["table_id"]: table for table in state["tables"]}
        waiting = [party["size"] for party in state["waiting_parties"] if party["status"] == "waiting"]
        pending = [candidate for candidate in state["candidates"] if candidate["status"] == "pending"]

        def item(candidate):
            table = tables[candidate["table_id"]]
            suitable = [size for size in waiting if size <= table["capacity"]]
            unserved = [size for size in suitable if not any(
                other["occupancy"] == "vacant" and other["readiness"] == "ready" and other["capacity"] >= size
                for other in tables.values()
            )]
            reason = f"Waiting party of {max(unserved)} needs this table's capacity" if unserved else "Oldest clearing work first"
            relevant = [table, *(other for other in tables.values() if other is not table and other["evidence_id"])]
            return bool(unserved), {"candidate_id": candidate["candidate_id"], "reason": reason,
                                   "evidence_ids": [other["evidence_id"] for other in relevant if other["evidence_id"]]}

        items = [fields for _, fields in sorted(map(item, pending), key=lambda pair: not pair[0])]
        for rank, fields in enumerate(items, 1):
            fields["rank"] = rank
        candidate_ids = [fields["candidate_id"] for fields in items]
        evidence = list(dict.fromkeys(ref for fields in items for ref in fields["evidence_ids"]))
        reason = items[0]["reason"] if items else "No pending clearing work"
        self.decision(state, "ranking", "rank_pending", reason, evidence,
                      self.dependencies(state, state["tables"]), candidate_ids=candidate_ids, items=items)
        return self.state()

    def assign_top(self, state, staff_id, *, expected_status=200):
        ranking = state["ranking"]
        candidate_id = ranking["candidate_ids"][0]
        return self.write(state, f"/candidates/{candidate_id}/assign", staff_id=staff_id,
                          decision_id=ranking["decision_id"], depends_on=ranking["depends_on"],
                          expected_status=expected_status)

    def on_step(self, step, response):
        path, body = step["path"], step["body"]
        if path == "/observations" and body["kind"] == "table_observation":
            video_time = body["video_time_s"]
            table_id = body["table_id"]
            if body["readiness"] == "needs_clearing" and response["result"] == "changed":
                state = self.state()
                table = next(table for table in state["tables"] if table["table_id"] == table_id)
                self.propose(state, table)
            if table_id == "tbl_04" and video_time == 45:
                state = self.rank(self.verify_pending(self.state()))
                self.assign_top(state, "stf_aisha", expected_status=422)
            elif table_id == "tbl_04" and video_time == 140:
                state = self.state()
                for task in state["tasks"]:
                    task_id = task["task_id"]
                    if task["table_id"] == "tbl_02":
                        table = next(table for table in state["tables"] if table["table_id"] == "tbl_02")
                        self.write(state, f"/tasks/{task_id}/resolve", evidence_id=table["evidence_id"])
                    else:
                        self.write(state, f"/tasks/{task_id}/unresolve", reason="No later ready evidence")
                self.rank(self.state())
        elif path == "/host/parties":
            self.rank(self.state())
        elif path == "/dispatch/hold" and not body["hold"]:
            state = self.rank(self.verify_pending(self.state()))
            self.assign_top(state, "stf_aisha")
            self.rank(self.state())
        elif path == "/staff/stf_ben/availability" and body["available"]:
            state = self.rank(self.verify_pending(self.state()))
            self.assign_top(state, "stf_ben")
            self.rank(self.state())


def run_ranked_fixture(client, fixture, *, evidence_root=None, step_delay=0):
    agent = RankedFixtureAgent(client)
    return play_fixture(client, fixture, evidence_root=evidence_root, on_step=agent.on_step, step_delay=step_delay)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", choices=("f1", "f1b"))
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--evidence-root", type=Path)
    parser.add_argument("--step-delay", type=float, default=0.1)
    args = parser.parse_args()
    if args.step_delay < 0:
        parser.error("--step-delay must be nonnegative")
    with httpx.Client(base_url=args.base_url) as client:
        try:
            run = run_ranked_fixture(client, args.fixture, evidence_root=args.evidence_root, step_delay=args.step_delay)
        except (httpx.HTTPStatusError, ValueError) as error:
            parser.exit(1, f"{error}\n")
    print(run.session_id)


if __name__ == "__main__":
    main()
