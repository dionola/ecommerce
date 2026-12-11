// Per-shop runtime config placeholder. IaC/deploy overwrites this file in
// the deployed static build, e.g.
//   window.__SHOP_CONFIG__ = { cmsUrl: "https://cms.example.com",
//     agentUrl: "https://agent.example.com", chatEnabled: false }
// Empty means: fall back to build-time VITE_* env (local development).
window.__SHOP_CONFIG__ = {}
