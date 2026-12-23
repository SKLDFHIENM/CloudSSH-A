const REPOS = [
  "SKLDFHIENM/CloudSSH-A",
  "SKLDFHIENM/CloudSSH-B",
  "SKLDFHIENM/CloudSSH-208",
];

const UPSTREAM = "newbietan/CloudSSH";
const SYNC_WORKFLOWS = {
  "SKLDFHIENM/CloudSSH-A": "sync-upstream.yml",
  "SKLDFHIENM/CloudSSH-B": "sync-upstream-standalone.yml",
  "SKLDFHIENM/CloudSSH-208": "sync-upstream-standalone.yml",
};

// 域名 -> 仓库 硬绑定，杜绝跨站错配
const SITES = [
  { host: "s.205.dpdns.org", repo: "SKLDFHIENM/CloudSSH-A" },
  { host: "s.206.dpdns.org", repo: "SKLDFHIENM/CloudSSH-B" },
  { host: "s.208.dpdns.org", repo: "SKLDFHIENM/CloudSSH-208" },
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

function ghHeaders(token) {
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
    headers: { ...ghHeaders(token), ...(options.headers || {}) },
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

async function ensureWorkflows(repo, token, report) {
  const list = await gh(`${API}/repos/${repo}/actions/workflows?per_page=100`, token);
  if (!list.ok || !list.data || !Array.isArray(list.data.workflows)) {
    report.push(`${repo}: list workflows failed status=${list.status}`);
    return;
  }
  for (const w of list.data.workflows) {
    const file = (w.path || "").split("/").pop();
    if (w.state !== "active" && WATCHED.has(file)) {
      const r = await gh(`${API}/repos/${repo}/actions/workflows/${w.id}/enable`, token, {
        method: "PUT",
      });
      report.push(`${repo}: enable ${file} (was ${w.state}) -> ${r.status}`);
    }
  }
}

async function isStale(repo, token, path, maxAgeMs) {
  const cm = await gh(`${API}/repos/${repo}/commits?path=${path}&per_page=1`, token);
  if (!cm.ok || !Array.isArray(cm.data) || !cm.data[0]) return true;
  const date = cm.data[0].commit?.author?.date;
  if (!date) return true;
  return Date.now() - Date.parse(date) > maxAgeMs;
}

async function dispatch(repo, token, workflow, report, tag) {
  const r = await gh(
    `${API}/repos/${repo}/actions/workflows/${workflow}/dispatches`,
    token,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main" }),
    }
  );
  report.push(`${tag}: dispatch ${repo}/${workflow} -> ${r.status}`);
  return r.ok || r.status === 204;
}

async function ensureHeartbeat(repo, token, report) {
  if (!(await isStale(repo, token, "docs/heartbeat.md", TWO_DAYS_MS))) return;
  await dispatch(repo, token, "heartbeat.yml", report, "heartbeat-stale");
}

// 带外巡检：直接回读线上 /api/config，异常则 dispatch deploy-account.yml 重新注入强制登录。
// 完全不依赖 GitHub 自身的 schedule 调度（已实测其新增工作流 cron 不触发）。
async function checkLiveAuth(token, report) {
  for (const site of SITES) {
    try {
      const res = await fetch(`https://${site.host}/api/config`, {
        headers: { "User-Agent": "cloudssh-auth-watchdog", "Cache-Control": "no-cache" },
        cf: { cacheTtl: 0 },
      });
      if (!res.ok) {
        report.push(`auth-check ${site.host}: HTTP ${res.status}`);
        continue;
      }
      const cfg = await res.json();
      const required = cfg.githubAuthRequired === true;
      const mode = cfg.authMode === "password";
      const hashOk = cfg.passwordHashInvalid !== true;
      if (required && mode && hashOk) {
        report.push(`auth-check ${site.host}: OK`);
        continue;
      }
      report.push(
        `auth-check ${site.host}: ABNORMAL required=${required} mode=${cfg.authMode} hashInvalid=${cfg.passwordHashInvalid} -> heal`
      );
      await dispatch(site.repo, token, "deploy-account.yml", report, "auth-heal");
    } catch (e) {
      report.push(`auth-check ${site.host}: ERROR ${String(e)}`);
    }
  }
}

// 带外检测上游更新：不依赖 GitHub 定时调度。
// 检查上游 HEAD 的 commit SHA 是否存在于本地仓库历史（merge 后必然包含），
// 404 表示落后，立即 dispatch 对应同步工作流。不能简单比较 HEAD SHA（merge commit 永不等）。
async function checkUpstreamSync(token, report) {
  const head = await gh(`${API}/repos/${UPSTREAM}/commits/main`, token);
  if (!head.ok || !head.data || !head.data.sha) {
    report.push(`upstream-check ${UPSTREAM}: read HEAD failed status=${head.status}`);
    return;
  }
  const sha = head.data.sha;
  for (const repo of REPOS) {
    try {
      const has = await gh(`${API}/repos/${repo}/commits/${sha}`, token);
      if (has.ok) {
        report.push(`upstream-check ${repo}: up-to-date`);
        continue;
      }
      if (has.status === 404) {
        report.push(`upstream-check ${repo}: behind upstream (${sha.slice(0,7)}) -> dispatch ${SYNC_WORKFLOWS[repo]}`);
        await dispatch(repo, token, SYNC_WORKFLOWS[repo], report, "upstream-sync");
      } else {
        report.push(`upstream-check ${repo}: check failed status=${has.status}`);
      }
    } catch (e) {
      report.push(`upstream-check ${repo}: ERROR ${String(e)}`);
    }
  }
}

async function run(token, opts = {}) {
  const report = [];
  if (!token) {
    report.push("GH_TOKEN missing");
    return report;
  }
  report.push(`token present (len=${token.length})`);
  for (const repo of REPOS) {
    try {
      await ensureWorkflows(repo, token, report);
      await ensureHeartbeat(repo, token, report);
    } catch (e) {
      report.push(`${repo}: unexpected error ${String(e)}`);
    }
  }
  if (opts.syncCheck !== false) {
    await checkUpstreamSync(token, report);
  }
  if (opts.authCheck !== false) {
    await checkLiveAuth(token, report);
  }
  report.push("watchdog run complete");
  return report;
}

export default {
  async scheduled(controller, env, ctx) {
    const report = await run(env.GH_TOKEN);
    console.log(report.join("\n"));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.searchParams.get("probe") === "1") {
      const report = [];
      await checkUpstreamSync(env.GH_TOKEN, report);
      await checkLiveAuth(env.GH_TOKEN, report);
      return text(report);
    }
    if (request.method === "POST") {
      const report = await run(env.GH_TOKEN);
      return text(report);
    }
    return new Response("cloudssh-auth-watchdog", { status: 200 });
  },
};

function text(lines) {
  return new Response(lines.join("\n"), {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
