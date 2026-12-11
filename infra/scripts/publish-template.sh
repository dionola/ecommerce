#!/usr/bin/env bash
# Publish synthesized CloudFormation templates for the portal Launch Stack.
#
# Usage:
#   CDK_ACCOUNT=<publisher-acct> CDK_REGION=ap-southeast-1 \
#     TEMPLATE_BUCKET=<bucket> TEMPLATE_PREFIX=v1 \
#     infra/scripts/publish-template.sh [chatbot-on|chatbot-off]
#
# What this does:
#   1. Synthesizes the CDK app in the requested mode (default: chatbot on
#      with Meta, agentRuntime=strands).
#   2. Uploads each stack template to s3://$TEMPLATE_BUCKET/$TEMPLATE_PREFIX/<mode>/.
#   3. Prints the Launch Stack URLs to put in portal TEMPLATE_URL.
#
# What this does NOT solve (still owed, see docs/self-host/aws.md):
#   The agent Lambda is a Docker image asset. Templates synthesized here
#   reference the image staged into the *publisher's* ECR during
#   `cdk deploy`. Publishing templates alone is not enough for a customer
#   Launch Stack until the image is replicated to a public/ECR-replicated
#   location (or the stack builds it via CodeBuild from the customer's
#   fork). Treat the output as the maintainer artifact for that work,
#   not a customer-ready one-click template yet.
set -euo pipefail

MODE="${1:-chatbot-on}"
BUCKET="${TEMPLATE_BUCKET:?set TEMPLATE_BUCKET}"
PREFIX="${TEMPLATE_PREFIX:-v1}"
ACCOUNT="${CDK_ACCOUNT:?set CDK_ACCOUNT}"
REGION="${CDK_REGION:-ap-southeast-1}"

cd "$(dirname "$0")/.."

case "$MODE" in
  chatbot-on)
    CONTEXT=(-c chatEnabled=true -c metaEnabled=true -c agentRuntime=strands)
    ;;
  chatbot-off)
    CONTEXT=(-c chatEnabled=false -c agentRuntime=strands)
    ;;
  *)
    echo "usage: $0 [chatbot-on|chatbot-off]" >&2
    exit 2
    ;;
esac

rm -rf cdk.out dist-templates
CDK_ACCOUNT="$ACCOUNT" CDK_REGION="$REGION" ./node_modules/.bin/cdk synth "${CONTEXT[@]}" >/dev/null
mkdir -p "dist-templates/$MODE"
cp cdk.out/*.template.json "dist-templates/$MODE/"

for template in dist-templates/$MODE/*.template.json; do
  aws s3 cp "$template" "s3://$BUCKET/$PREFIX/$MODE/$(basename "$template")" \
    --region "$REGION" --only-show-errors
  echo "uploaded: s3://$BUCKET/$PREFIX/$MODE/$(basename "$template")"
done

cat <<EOF

Next steps (manual, maintainer):
  1. Replicate the staged agent-strands ECR image to a customer-accessible
     registry and update the Agent stack template's image reference, OR
     add the CodeBuild-from-fork stage described in docs/self-host/aws.md.
  2. Point portal/index.html TEMPLATE_URL at the public template URL and
     verify a Launch Stack create in a throwaway AWS account.
  3. Cross-stack references between the three templates mean a real
     one-click experience likely wants a single nested-stack template —
     treat multi-template selection as an open design item, not solved here.
EOF
