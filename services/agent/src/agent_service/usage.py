"""Counts of AI model calls, as a CloudWatch metric, and the switch that pauses them.

Every chat turn, reply suggestion and photo read costs model time. Each call prints one
line in CloudWatch's embedded metric format; on Lambda, CloudWatch turns those lines into
the Shop/ModelCalls metric. The stack's alarms watch it, and if calls run away (a script
hammering the chat, say), a small function sets AI_PAUSED and reloads the API, which then
answers model requests with a short "paused" message while booking keeps working
(infra/lib/shop-stack.ts, docs/AWS.md).
"""

import json
import os
import time

NAMESPACE = "Shop"
METRIC = "ModelCalls"

CHAT_PAUSED = "Chat is paused right now. You can still book on the Book tab."
READ_PAUSED = "Photo reading is paused right now. Answer the hair questions instead."


def record_model_call(kind: str, clock=time.time) -> None:
    """Count one model call ("chat", "suggestions", "hair_read", "owner_chat"). Only on
    Lambda, where CloudWatch reads the line; elsewhere it would just be noise."""
    if not os.environ.get("AWS_LAMBDA_FUNCTION_NAME"):
        return
    line = {
        "_aws": {
            "Timestamp": int(clock() * 1000),
            "CloudWatchMetrics": [
                {
                    "Namespace": NAMESPACE,
                    "Dimensions": [[]],
                    "Metrics": [{"Name": METRIC, "Unit": "Count"}],
                }
            ],
        },
        METRIC: 1,
        "kind": kind,
    }
    print(json.dumps(line), flush=True)
