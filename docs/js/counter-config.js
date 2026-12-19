// Where the counter lives (counter/worker.js). Empty = the site counts nothing, and
// stats.html says "No data". Set after `wrangler deploy`, e.g.
//   endpoint: "https://lca-counter.<account>.workers.dev"   (deployed 19 Dec 2026)
// The two hosts are the only places that count: a local preview or a test never does.
window.LCA_COUNTER = window.LCA_COUNTER || {
    endpoint: "https://lca-counter.epns-attestation-worker.workers.dev",
    hosts: ["ihr-digital.github.io", "docuracy.github.io"]
};
