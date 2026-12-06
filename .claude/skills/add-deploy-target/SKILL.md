---
name: add-deploy-target
description: Add a new deploy target with its own IaC folder, adapters, runbook, make targets, smoke test, eval record and teardown check. Use when adding a cloud target under deploy/.
---

# Add a deploy target

Use this when adding a target under `deploy/<target>/`. A target is not done until it has been
deployed, tested, recorded and torn down (except AWS, which stays up).

## Read first

- `docs/adr/0009-four-deploy-targets.md`
- `docs/deploy.md`
- `README.md` § Deployment
- `docs/GAP_AUDIT.md` § 6 (cost envelope)

## Required layout

```text
deploy/<target>/
  README.md          prerequisites, one-command deploy, smoke, destroy, cost notes
  Makefile           deploy-<target>, smoke-<target>, test-<target>, destroy-<target>
  <iac>/             CDK or Terraform, with validation/plan in CI
  env.example        names only, no secrets
```

## Rules

1. **Portable core only.** Use the existing storage/queue/LLM/embedding/safety/secret
   adapters. Add an adapter only if the target genuinely needs a new primitive.
2. **No secrets in git.** Use the platform secret store; `.env.example` has names only.
3. **Least privilege.** IAM roles, managed identities and service accounts get only the
   actions the app uses.
4. **Scale to zero where the target supports it.** Document cold starts honestly.
5. **Budget alert before the first deploy.** Suggested AWS $10/month, Azure $5, GCP $5; ask
   for approval.
6. **No DNS change without explicit approval.** Prefer platform default URLs for test runs.
7. **Teardown is part of the feature.** `make destroy-<target>` must remove every billable
   resource and the runbook must say how to verify that.
8. **Same tests everywhere.** Smoke test, Playwright suite, real-model eval subset, results
   JSON with deploy time, cold start, p50/p95, eval scores, model ids and cost.
9. **CI validates IaC.** `cdk synth` + assertions, or `terraform fmt -check`, `validate`,
   `plan` with no credentials where possible.

## Steps

1. Create the folder and README runbook.
2. Add the IaC and make targets.
3. Wire environment variables through the platform secret store.
4. Deploy with approval; run the smoke test and Playwright.
5. Run the real-model eval subset with a budget cap.
6. Write `docs/deploy/results/<target>-<date>.json` and update
   `docs/deploy/comparison.md`.
7. Destroy; verify nothing billable remains; record the teardown in the runbook.
8. Add the target to the README table and the cost comparison.

## Do not

- Copy the application into a target-specific fork.
- Leave a database, registry, NAT Gateway, load balancer or log group running after a test.
- Claim a measured cost without the bill or a calculator export.
- Use a commercial Vercel plan feature without noting the plan limit.
