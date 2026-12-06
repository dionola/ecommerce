# ADR 0012 — AWS CMS-to-Aurora connectivity

**Status:** proposed (decide before the AWS deploy)
**Date:** 6 December 2026

## Context

The AWS target hosts Payload on Amplify Hosting. Amplify compute is not inside a VPC, so it
cannot use a private subnet route to Aurora. The alternatives all have cost or latency
consequences:

- a NAT Gateway (~US$40/month) to put the compute in a VPC,
- RDS Proxy (minimum capacity charge, and it can keep Aurora awake),
- a public Aurora endpoint with TLS and a restrictive security group,
- a different database (Neon) that is not AWS.

Aurora Serverless v2 can scale to 0 ACU, but only when no connections remain. A long-lived
pool or frequent health check will keep it billing.

## Decision (proposed)

Use a **public Aurora endpoint with TLS, a strong generated credential, a restrictive
security group** (document the allowed source ranges and where they come from), and a **tiny
connection pool (1–2 connections per function, short idle timeout)**. Avoid NAT Gateway and
RDS Proxy. Record the measured cold start and the security review in the AWS runbook.

If the Amplify SSR spike fails, fall back to the agent's Lambda container + Web Adapter for
the CMS and revisit the network path.

## Alternatives considered

See Context. A Neon database on AWS would be cheaper at idle but would weaken the "AWS
native" story and add a second vendor to the live target.

## Consequences

- The database is reachable from the public internet, so TLS, credentials, security-group
  scope and monitoring are non-negotiable.
- Amplify egress ranges can change; the security group needs an owner and a check.
- The first request after idle waits for Aurora resume (~15 s); the storefront must show a
  loading state and the runbook must document it.
- This ADR is not accepted until the spike is run in the target account.
