"""Host, staff, and dispatch inputs."""

from .state import Rejected, timestamp


def party_input(tx, body):
    size = body.get("size")
    status = body.get("status")
    source = body.get("source")
    if type(size) is not int or size < 1 or status not in ("waiting", "seated", "left"):
        raise Rejected("invalid_party")
    if not isinstance(source, str) or not source:
        raise Rejected("invalid_party_source")
    table_id = body.get("table_id")
    if table_id is not None:
        tx.table(table_id)

    parties = tx.state["waiting_parties"]
    party_id = body.get("party_id")
    if party_id is None:
        party = {
            "party_id": tx.next_id("pty"),
            "checked_in_at": timestamp(tx.now),
            "checked_in_video_s": tx.state["video_time_s"],
        }
        parties.append(party)
    else:
        party = next((party for party in parties if party["party_id"] == party_id), None)
        if party is None:
            raise Rejected("unknown_party")

    fields = {"size": size, "status": status, "table_id": table_id, "source": source}
    if any(party.get(key) != value for key, value in fields.items()):
        demand_changed = party.get("status") != status or (status == "waiting" and party["size"] != size)
        party.update(fields)
        tx.emit("waiting_party_changed", "host", "external", party.copy())
        if demand_changed:
            tx.bump("demand_rev")
    return {"party_id": party["party_id"], "status": party["status"]}


def staff_checkin(tx, body):
    staff_id = body.get("staff_id")
    name = body.get("name")
    role = body.get("role")
    status = body.get("status")
    if not isinstance(staff_id, str) or not staff_id.startswith("stf_") or len(staff_id) <= 4:
        raise Rejected("invalid_staff_id")
    if not isinstance(name, str) or not name.strip() or status not in ("in", "out"):
        raise Rejected("invalid_staff")
    if role not in tx.runtime["staff_roles"]:
        raise Rejected("unknown_staff_role")

    staff_list = tx.state["staff"]
    staff = next((staff for staff in staff_list if staff["staff_id"] == staff_id), None)
    checked_in = status == "in"
    if staff is None:
        if not checked_in:
            raise Rejected("unknown_staff")
        staff = {
            "staff_id": staff_id, "checked_in": False,
            "available": False, "committed_task_id": None,
        }
        staff_list.append(staff)
    if not checked_in and staff["committed_task_id"] is not None:
        raise Rejected("staff_busy")
    presence_changed = staff["checked_in"] != checked_in
    role_changed = staff.get("role") != role
    name_changed = staff.get("name") != name
    if presence_changed:
        staff.update(checked_in=checked_in, available=checked_in)
    if presence_changed or role_changed or name_changed:
        staff.update(name=name, role=role)
        staff["eligible_for_new_task"] = staff_eligible(staff)
        tx.emit("staff_checked_in" if checked_in else "staff_checked_out", "staff", "external", staff.copy())
        if presence_changed or (role_changed and checked_in):
            tx.bump("staff_rev")
    return {"staff_id": staff_id, "checked_in": checked_in}


def staff_available(tx, body, staff_id):
    available = body.get("available")
    note = body.get("note")
    if type(available) is not bool or (note is not None and not isinstance(note, str)):
        raise Rejected("invalid_availability")
    staff = next((staff for staff in tx.state["staff"] if staff["staff_id"] == staff_id), None)
    if staff is None or not staff["checked_in"]:
        raise Rejected("staff_not_checked_in")
    if available != staff["available"]:
        staff["available"] = available
        staff["eligible_for_new_task"] = staff_eligible(staff)
        tx.emit("staff_availability_changed", "staff", "external", {**staff, "note": note})
        tx.bump("staff_rev")
    return {"staff_id": staff_id, "available": available}


def staff_eligible(staff):
    return staff["checked_in"] and staff["available"] and staff["committed_task_id"] is None


def dispatch_hold(tx, body):
    hold = body.get("hold")
    reason = body.get("reason")
    if type(hold) is not bool or not isinstance(reason, str):
        raise Rejected("invalid_dispatch_hold")
    dispatch = tx.state["dispatch_hold"]
    if hold != dispatch["hold"] or reason != dispatch["reason"]:
        dispatch.update(hold=hold, reason=reason, changed_at=timestamp(tx.now))
        tx.emit("dispatch_hold_changed", "operator", "external", dispatch.copy())
    return dispatch.copy()
