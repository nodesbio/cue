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
"""

import hmac
import json
import os

import boto3
from botocore.exceptions import ClientError

BUCKET = os.environ["BUCKET"]
KEY = os.environ["KEY"]
TOKEN_PARAM = os.environ["TOKEN_PARAM"]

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


def handler(event, _context):
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    auth = headers.get("authorization", "")
    given = auth[7:] if auth.startswith("Bearer ") else ""
    if not given or not hmac.compare_digest(given, _expected_token()):
        return _resp(401, json.dumps({"status": "unauthorized"}))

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
