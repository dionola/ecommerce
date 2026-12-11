# v3 setup guide — superseded

This guide described the first v3 iteration (Vercel startup track, Azure
learning track, Amplify Gen 3 tangents). Per
[ADR 0024](adr/0024-selfhost-two-profiles.md) that design is superseded:
v3 now has exactly two IaC profiles — the **Startup Stack** (Fly + Neon +
Cloudflare via OpenTofu) and **AWS** (CDK, Strands chatbot on Lambda) —
with no GCP and Azure parked.

**Canonical guide: [docs/self-host/](self-host/README.md)**
([Startup Stack](self-host/startup-stack.md) ·
[AWS](self-host/aws.md)).

The screenshots in `docs/assets/v3-*.jpg` were captured from the earlier
portal/storefront build and still illustrate the chatbot on/off behaviour;
re-capture them when the portal is published with real URLs.
