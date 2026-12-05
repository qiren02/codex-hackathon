"""Opt-in replay policy for local integration with a Part C worker."""


class ReplayReadinessPolicy:
    """Allow neutral checks through the transaction while clearing stays unverified."""

    verifier_configured = False

    @staticmethod
    def can_propose(context):
        # The command handlers have already checked the task-specific facts and evidence.
        return "ok"

    @staticmethod
    def can_assign(context):
        if context["candidate"]["task_type"] == "readiness_check":
            return "ok"
        return ["verification_required"]

    @staticmethod
    def can_resolve(context):
        if context["task"]["task_type"] != "readiness_check":
            return ["verification_required"]
        if context["evidence"]["source_kind"] != "camera_real":
            return ["evidence_not_current"]
        return "ok"
