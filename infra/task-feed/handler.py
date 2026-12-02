"""cue-task-feed — serve cue-tasks.json to the Cue iOS app.

mp-cli on the Mac (HubSpot -> OmniFocus -> `mp cue export`) uploads
s3://$BUCKET/$KEY; Cue polls this Function URL with
`Authorization: Bearer <token>`. The object holds contact names and phone
numbers, so the bucket is private and every request must carry the token
stored in SSM ($TOKEN_PARAM, SecureString). Replaced the iCloud-container
transport (2026-12-02): macOS refused uploads into an iOS-only app's
container (NSCocoaErrorDomain 4355).

Responses:
  200  the JSON, Cache-Control: no-store, ETag
  304  If-None-Match matched (nothing new since the last poll)
  401  missing/wrong token (constant-time compare)
  404  {"status":"missing"} — nothing uploaded yet

POST /done {"id": "<OF task id>", "title": "..."} — Cue checked a task off.
Appended to s3://$BUCKET/$DONE_KEY, which mp reads on each sync and applies
in OmniFocus (-> HubSpot). See _mark_done.
"""

import base64
import hmac
import json
import os
import re
from datetime import datetime, timedelta, timezone

import boto3
from botocore.exceptions import ClientError

BUCKET = os.environ["BUCKET"]
KEY = os.environ["KEY"]
DONE_KEY = os.environ.get("DONE_KEY", "cue-completions.json")
TOKEN_PARAM = os.environ["TOKEN_PARAM"]
DONE_TTL = timedelta(days=7)
MAX_DONE = 500
# OmniFocus primary keys are short alphanumerics; allow a little slack.
ID_RE = re.compile(r"[A-Za-z0-9_.\-]{1,100}")

s3 = boto3.client("s3")
_token = None  # cached per execution environment


def _expected_token() -> str:
    global _token
    if _token is None:
        ssm = boto3.client("ssm")
        _token = ssm.get_parameter(Name=TOKEN_PARAM, WithDecryption=True)["Parameter"]["Value"]
    return _token


def _resp(code, body=None, headers=None):
    h = {"Cache-Control": "no-store", "Content-Type": "application/json"}
    h.update(headers or {})
    return {"statusCode": code, "headers": h, "body": "" if body is None else body}


def _read_completions():
    """(doc, etag) for cue-completions.json; ({...empty}, None) if absent."""
    try:
        obj = s3.get_object(Bucket=BUCKET, Key=DONE_KEY)
    except ClientError as e:
        if e.response["Error"]["Code"] in ("404", "NoSuchKey", "NotFound"):
            return {"version": 1, "completions": []}, None
        raise
    return json.loads(obj["Body"].read()), obj["ETag"]


def _mark_done(event):
    """POST /done {"id", "title"?} — append to cue-completions.json.

    Read-modify-write guarded by S3 conditional writes (If-Match / If-None-Match)
    so two concurrent posts can't drop each other's entry; retried on conflict.
    Deduped by id; entries older than DONE_TTL are pruned (mp has long since
    completed them in OmniFocus, and Cue stops hiding them after the same TTL).
    """
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    try:
        req = json.loads(raw)
    except ValueError:
        return _resp(400, json.dumps({"status": "bad-json"}))
    task_id = req.get("id") if isinstance(req, dict) else None
    if not isinstance(task_id, str) or not ID_RE.fullmatch(task_id):
        return _resp(400, json.dumps({"status": "bad-id"}))
    title = req.get("title")
    title = title[:200] if isinstance(title, str) else ""

    now = datetime.now(timezone.utc)
    for _ in range(5):
        doc, etag = _read_completions()
        keep = []
        for c in doc.get("completions", []):
            try:
                age = now - datetime.fromisoformat(c["completedAt"])
            except (KeyError, TypeError, ValueError):
                continue
            if age <= DONE_TTL and c.get("id") != task_id:
                keep.append(c)
        keep.append({"id": task_id, "completedAt": now.isoformat(timespec="seconds"), "title": title})
        body = json.dumps({"version": 1, "completions": keep[-MAX_DONE:]})
        cond = {"IfMatch": etag} if etag else {"IfNoneMatch": "*"}
        try:
            s3.put_object(Bucket=BUCKET, Key=DONE_KEY, Body=body,
                          ContentType="application/json", **cond)
        except ClientError as e:
            if e.response["Error"]["Code"] in ("PreconditionFailed", "ConditionalRequestConflict"):
                continue  # someone else wrote; re-read and retry
            raise
        return _resp(200, json.dumps({"status": "ok", "pending": len(keep)}))
    return _resp(409, json.dumps({"status": "conflict"}))


def handler(event, _context):
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    auth = headers.get("authorization", "")
    given = auth[7:] if auth.startswith("Bearer ") else ""
    if not given or not hmac.compare_digest(given, _expected_token()):
        return _resp(401, json.dumps({"status": "unauthorized"}))

    http = (event.get("requestContext") or {}).get("http") or {}
    if http.get("method") == "POST" and event.get("rawPath") == "/done":
        return _mark_done(event)
    if http.get("method") not in (None, "GET"):
        return _resp(405, json.dumps({"status": "method-not-allowed"}))

    try:
        head = s3.head_object(Bucket=BUCKET, Key=KEY)
    except ClientError as e:
        if e.response["Error"]["Code"] in ("404", "NoSuchKey", "NotFound"):
            return _resp(404, json.dumps({"status": "missing"}))
        raise

    etag = head["ETag"]
    last_mod = head["LastModified"].isoformat()
    if headers.get("if-none-match") == etag:
        return _resp(304, headers={"ETag": etag, "X-Uploaded-At": last_mod})

    body = s3.get_object(Bucket=BUCKET, Key=KEY)["Body"].read().decode("utf-8")
    return _resp(200, body, {"ETag": etag, "X-Uploaded-At": last_mod})
