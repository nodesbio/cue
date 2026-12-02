#!/usr/bin/env bash
# Deploy cue-task-feed: private S3 bucket + token-checked Lambda Function URL.
# Idempotent: re-running updates code/config and leaves the token alone.
#
#   AWS_PROFILE=default ./infra/task-feed/deploy.sh
#
# Prints the Function URL. The token lives in SSM ($TOKEN_PARAM); read it with
#   aws ssm get-parameter --name /cue/task-feed/token --with-decryption \
#     --query Parameter.Value --output text
set -euo pipefail

REGION="${AWS_REGION:-us-east-2}"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
NAME=cue-task-feed
BUCKET="cue-task-feed-${ACCOUNT}"
KEY=cue-tasks.json
DONE_KEY=cue-completions.json
TOKEN_PARAM=/cue/task-feed/token
ROLE="${NAME}-lambda"
HERE="$(cd "$(dirname "$0")" && pwd)"

echo "account=$ACCOUNT region=$REGION bucket=$BUCKET"

# --- bucket: private, encrypted, versioned off (ephemeral feed) -------------
if ! aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
    --create-bucket-configuration LocationConstraint="$REGION" >/dev/null
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
aws s3api put-bucket-ownership-controls --bucket "$BUCKET" \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
# Deny non-TLS access.
aws s3api put-bucket-policy --bucket "$BUCKET" --policy "$(cat <<EOF
{"Version":"2012-10-17","Statement":[{"Sid":"TLSOnly","Effect":"Deny","Principal":"*","Action":"s3:*",
 "Resource":["arn:aws:s3:::$BUCKET","arn:aws:s3:::$BUCKET/*"],
 "Condition":{"Bool":{"aws:SecureTransport":"false"}}}]}
EOF
)"

# --- token: generated once, never overwritten --------------------------------
if ! aws ssm get-parameter --name "$TOKEN_PARAM" --region "$REGION" >/dev/null 2>&1; then
  aws ssm put-parameter --name "$TOKEN_PARAM" --type SecureString --region "$REGION" \
    --value "$(openssl rand -hex 32)" >/dev/null
  echo "created token $TOKEN_PARAM"
fi

# --- role: logs + read one object + read the token ---------------------------
if ! aws iam get-role --role-name "$ROLE" >/dev/null 2>&1; then
  aws iam create-role --role-name "$ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$ROLE" \
    --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole
  sleep 10 # IAM propagation before Lambda can assume it
fi
aws iam put-role-policy --role-name "$ROLE" --policy-name read-feed --policy-document "$(cat <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"s3:GetObject","Resource":["arn:aws:s3:::$BUCKET/$KEY","arn:aws:s3:::$BUCKET/$DONE_KEY"]},
 {"Effect":"Allow","Action":"s3:PutObject","Resource":"arn:aws:s3:::$BUCKET/$DONE_KEY"},
 {"Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::$BUCKET",
  "Condition":{"StringEquals":{"s3:prefix":["$KEY","$DONE_KEY"]}}},
 {"Effect":"Allow","Action":"ssm:GetParameter","Resource":"arn:aws:ssm:$REGION:$ACCOUNT:parameter$TOKEN_PARAM"},
 {"Effect":"Allow","Action":"kms:Decrypt","Resource":"*",
  "Condition":{"StringEquals":{"kms:ViaService":"ssm.$REGION.amazonaws.com"}}}
]}
EOF
)"
ROLE_ARN="$(aws iam get-role --role-name "$ROLE" --query Role.Arn --output text)"

# --- function -----------------------------------------------------------------
ZIP="$(mktemp -d)/fn.zip"
(cd "$HERE" && zip -q "$ZIP" handler.py)
ENV="Variables={BUCKET=$BUCKET,KEY=$KEY,DONE_KEY=$DONE_KEY,TOKEN_PARAM=$TOKEN_PARAM}"
if aws lambda get-function --function-name "$NAME" --region "$REGION" >/dev/null 2>&1; then
  aws lambda update-function-code --function-name "$NAME" --region "$REGION" --zip-file "fileb://$ZIP" >/dev/null
  aws lambda wait function-updated --function-name "$NAME" --region "$REGION"
  aws lambda update-function-configuration --function-name "$NAME" --region "$REGION" --environment "$ENV" >/dev/null
else
  aws lambda create-function --function-name "$NAME" --region "$REGION" \
    --runtime python3.13 --architectures arm64 --handler handler.handler \
    --memory-size 128 --timeout 5 --role "$ROLE_ARN" \
    --environment "$ENV" --zip-file "fileb://$ZIP" >/dev/null
fi
aws lambda wait function-active-v2 --function-name "$NAME" --region "$REGION"
# Cap blast radius of an abusive caller: a handful of concurrent runs is plenty
# for one phone polling once a minute.
aws lambda put-function-concurrency --function-name "$NAME" --region "$REGION" \
  --reserved-concurrent-executions 2 >/dev/null

# --- Function URL (auth NONE; the token check is in the handler) ---------------
if ! aws lambda get-function-url-config --function-name "$NAME" --region "$REGION" >/dev/null 2>&1; then
  aws lambda create-function-url-config --function-name "$NAME" --region "$REGION" --auth-type NONE >/dev/null
  aws lambda add-permission --function-name "$NAME" --region "$REGION" \
    --statement-id url-invoke --action lambda:InvokeFunctionUrl --principal '*' \
    --function-url-auth-type NONE >/dev/null
  aws lambda add-permission --function-name "$NAME" --region "$REGION" \
    --statement-id url-invoke-fn --action lambda:InvokeFunction --principal '*' \
    --invoked-via-function-url >/dev/null 2>&1 || echo "note: lambda:InvokeFunction via-URL permission not added (older CLI?)"
fi

aws logs put-retention-policy --log-group-name "/aws/lambda/$NAME" --retention-in-days 14 --region "$REGION" 2>/dev/null || true

echo "url=$(aws lambda get-function-url-config --function-name "$NAME" --region "$REGION" --query FunctionUrl --output text)"
echo "upload: aws s3 cp cue-tasks.json s3://$BUCKET/$KEY"
