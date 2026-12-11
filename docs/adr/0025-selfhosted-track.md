# ADR 0025 — Add self-hosted profile (Docker Compose + Cloudflare Tunnel)

**Status:** accepted
**Date:** 2026-12-11
**Amends:** ADR 0024 (two profiles → three)

## Context

Owners who already run a home server/mini-PC/VPS (or refuse per-service
vendor bills) need a profile where everything runs on their own machine.
Cloudflare Tunnel publishes loopback-bound services over outbound-only
connections, giving stable HTTPS hostnames with no router port-forwarding
and no public IP requirement — the standard "expose a home service
safely" pattern.

## Decision

1. **Third portal track `selfhosted`.** The manifest
   (`portal/generate.mjs`: `toSelfHostedEnv`/`toSelfHostedOutputs`) emits
   a placeholder-only `.env` for `deploy/self-hosted/docker-compose.yml`;
   chatbot on = Compose profile `chatbot` (agent container exists), off =
   no agent container. LLM provider on this track is the OpenAI-compatible
   key (Bedrock rejected by validation, as on Startup).
2. **Stack:** Postgres+pgvector container (internal only), Payload CMS
   full image (migrates on boot; larger than the Fly standalone image —
   deliberate for one-owner machines), Caddy-served storefront, optional
   LangGraph agent. All host ports bind `127.0.0.1`.
3. **Exposure:** Cloudflare Tunnel only. Named tunnel on a
   Cloudflare-DNS domain (`shop.`/`cms.`/`agent.` hostnames) for stable
   URLs (Meta/Google need them); `trycloudflare` quick tunnels documented
   as demo-only. Optional Cloudflare Access scoped to the `/admin` path
   on the CMS hostname (never the whole hostname — that would break
   public store API calls).
4. **Secrets:** the owner's `.env` file (chmod 600); the portal generates
   placeholders only.

## Consequences

- Three tracks share one manifest and one core; self-hosted is the
  cheapest to run and the most owner-responsible (host patching, backups,
  power/network). Guide: `docs/self-host/self-hosted.md`.
- Compose templates are validated as YAML/generator tests here; a booted
  stack smoke test is owed where Docker is available.
