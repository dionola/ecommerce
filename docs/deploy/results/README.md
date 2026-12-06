# Deployment results

Committed records of real deployment runs. There is **no AWS run yet** (6 December 2026): the
target is scaffolded and `cdk synth` passes, but this checkout has no AWS CLI or credentials.

A result file should record:

- target, account alias/id, region, commit, timestamp
- CDK stack ids and outputs
- deploy duration, cold start, p50/p95 latency
- smoke-test results (`/health`, cited answer, checkout, Meta queue, Sentry/Langfuse trace)
- eval subset: model id, dataset version, scores, ₱ cost
- resources created and the teardown/cutover decision

Do not commit secrets, DSNs, account passwords or raw customer data.
