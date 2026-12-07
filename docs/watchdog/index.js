const REPOS = [
  "SKLDFHIENM/CloudSSH-A",
  "SKLDFHIENM/CloudSSH-B",
  "SKLDFHIENM/CloudSSH-208",
];

const WATCHED = new Set([
  "auth-guard.yml",
  "heartbeat.yml",
  "deploy-account.yml",
  "sync-upstream.yml",
  "sync-upstream-standalone.yml",
  "deploy-on-sync.yml",
]);

const API = "https://api.github.com";
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

function headers(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "cloudssh-auth-watchdog",
    "X-GitHub-Api-Version": "2026-03-10",
  };
}

async function gh(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { ...headers(token), ...(options.headers || {}) },
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

async function ensureWorkflows(repo, token) {
  const list = await gh(`${API}/repos/${repo}/actions/workflows?per_page=100`, token);
  if (!list.ok || !list.data || !Array.isArray(list.data.workflows)) {
    console.error(`${repo}: list workflows failed status=${list.status}`);
    return;
  }
  for (const w of list.data.workflows) {
    const file = (w.path || "").split("/").pop();
    if (w.state !== "active" && WATCHED.has(file)) {
      const r = await gh(`${API}/repos/${repo}/actions/workflows/${w.id}/enable`, token, {
        method: "PUT",
      });
      console.log(`${repo}: enable ${file} (was ${w.state}) -> ${r.status}`);
    }
  }
}

async function ensureHeartbeat(repo, token) {
  const cm = await gh(
    `${API}/repos/${repo}/commits?path=docs/heartbeat.md&per_page=1`,
    token
  );
  let stale = true;
  if (cm.ok && Array.isArray(cm.data) && cm.data[0]) {
    const date = cm.data[0].commit?.author?.date;
    if (date) stale = Date.now() - Date.parse(date) > TWO_DAYS_MS;
  }
  if (!stale) return;
  const d = await gh(
    `${API}/repos/${repo}/actions/workflows/heartbeat.yml/dispatches`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main" }),
    }
  );
  console.log(`${repo}: heartbeat stale -> dispatch ${d.status}`);
}

async function run(token) {
  if (!token) {
    console.error("GH_TOKEN missing");
    return;
  }
  for (const repo of REPOS) {
    try {
      await ensureWorkflows(repo, token);
      await ensureHeartbeat(repo, token);
    } catch (e) {
      console.error(`${repo}: unexpected error ${String(e)}`);
    }
  }
  console.log("watchdog run complete");
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(run(env.GH_TOKEN));
  },
  async fetch(request, env, ctx) {
    if (request.method === "POST") {
      ctx.waitUntil(run(env.GH_TOKEN));
      return new Response("watchdog triggered", { status: 200 });
    }
    return new Response("cloudssh-auth-watchdog", { status: 200 });
  },
};
