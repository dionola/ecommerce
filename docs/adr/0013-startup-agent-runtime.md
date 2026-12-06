# ADR 0013 — Startup target's agent runtime

**Status:** proposed (decide before the startup deploy)
**Date:** 6 December 2026

## Context

The startup target already uses Vercel for the storefront and CMS, Neon for Postgres and
Cloudflare for edge/DNS. The agent can either run as a Vercel Python function (keeps the
"startup stack" coherent) or reuse the AWS Lambda container (less work, but adds AWS to the
startup story).

## Decision (proposed)

Run the agent as a **Vercel Python function** on the startup target, and keep the AWS Lambda
container for the AWS target. Both use the same provider layer and tool code. If Vercel's
Python runtime cannot meet the streaming or cold-start target, fall back to the Lambda agent
and record the measurement.

## Alternatives considered

- **Reuse the Lambda agent.** Less work, but the startup target stops being a pure
  Vercel/Neon/Cloudflare stack and the comparison is less interesting.
- **Cloud Run for the startup agent.** Adds a third cloud to a "startup" story.

## Consequences

- Two runtime adapters must be tested, but the business code stays shared.
- Vercel function duration/streaming limits must be measured and documented.
- The choice is not final until the phase runs the smoke test and records cold start/latency.
