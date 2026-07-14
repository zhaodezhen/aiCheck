/*
Universal AI availability panel for Surge.

The script checks the current outbound node by querying public IP metadata,
then probes common AI services with lightweight web requests.
*/

const DEFAULT_TIMEOUT = 5000;

const SERVICES = [
  {
    key: "openai",
    name: "OpenAI / ChatGPT",
    url: "https://chatgpt.com/cdn-cgi/trace",
    parse: (body) => {
      const loc = matchLine(body, "loc");
      return loc ? `Cloudflare LOC ${loc}` : "";
    },
  },
  {
    key: "claude",
    name: "Claude",
    probes: [
      { url: "https://claude.ai/login", role: "page" },
      { url: "https://claude.ai/api/organizations", role: "auth" },
      { url: "https://claude.ai/favicon.ico", role: "asset" },
    ],
  },
  {
    key: "gemini",
    name: "Gemini",
    url: "https://gemini.google.com/",
  },
  {
    key: "copilot",
    name: "Microsoft Copilot",
    url: "https://copilot.microsoft.com/",
  },
  {
    key: "perplexity",
    name: "Perplexity",
    url: "https://www.perplexity.ai/",
  },
  {
    key: "grok",
    name: "Grok",
    url: "https://grok.com/",
  },
  {
    key: "meta",
    name: "Meta AI",
    url: "https://www.meta.ai/",
  },
  {
    key: "poe",
    name: "Poe",
    probes: [
      { url: "https://poe.com/", role: "page" },
      { url: "https://poe.com/api/settings", role: "api" },
      { url: "https://poe.com/favicon.ico", role: "asset" },
    ],
  },
  {
    key: "huggingface",
    name: "Hugging Face",
    url: "https://huggingface.co/",
  },
];

const args = parseArgument(typeof $argument === "string" ? $argument : "");
const timeout = Number(args.timeout || DEFAULT_TIMEOUT);
const selectedKeys = String(args.services || "")
  .split(",")
  .map((item) => item.trim().toLowerCase())
  .filter(Boolean);
const services = selectedKeys.length
  ? SERVICES.filter((service) => selectedKeys.includes(service.key))
  : SERVICES;

main();

async function main() {
  const startedAt = Date.now();
  const [nodeInfo, results] = await Promise.all([
    getNodeInfo(timeout),
    Promise.all(services.map((service) => probeService(service, timeout))),
  ]);

  const okCount = results.filter((item) => item.level === "ok").length;
  const warnCount = results.filter((item) => item.level === "warn").length;
  const title = `通用AI检测 ${okCount}/${results.length}`;
  const iconColor = okCount === results.length ? "#22a06b" : okCount ? "#f5a524" : "#d93025";
  const lines = [
    formatNodeInfo(nodeInfo),
    "",
    `服务: ${okCount} 可连接 / ${warnCount} 需确认 / ${results.length - okCount - warnCount} 失败`,
    "",
    ...results.map(formatResult),
    "",
    `耗时: ${Date.now() - startedAt} ms`,
  ];

  $done({
    title,
    content: lines.join("\n"),
    icon: args.icon || "sparkles",
    "icon-color": args["icon-color"] || iconColor,
  });
}

function getNodeInfo(ms) {
  const endpoints = [
    {
      url: "https://www.cloudflare.com/cdn-cgi/trace",
      parse: (body) => {
        const lines = parseTrace(body);
        return {
          ip: lines.ip,
          country: lines.loc,
          region: "",
          city: "",
          asn: "",
          org: "Cloudflare Trace",
        };
      },
    },
    {
      url: "https://ipwho.is/",
      parse: (data) => ({
        ip: data.ip,
        country: data.country,
        region: data.region,
        city: data.city,
        asn: data.connection && data.connection.asn ? `AS${data.connection.asn}` : "",
        org: data.connection && data.connection.org,
      }),
    },
    {
      url: "https://ipapi.co/json/",
      parse: (data) => ({
        ip: data.ip,
        country: data.country_name || data.country,
        region: data.region,
        city: data.city,
        asn: data.asn,
        org: data.org,
      }),
    },
    {
      url: "https://api.ip.sb/geoip",
      parse: (data) => ({
        ip: data.ip,
        country: data.country,
        region: data.region,
        city: data.city,
        asn: data.asn,
        org: data.organization || data.isp,
      }),
    },
    {
      url: "https://ipinfo.io/json",
      parse: (data) => ({
        ip: data.ip,
        country: data.country,
        region: data.region,
        city: data.city,
        asn: data.org,
        org: data.org,
      }),
    },
  ];

  return endpoints.reduce((chain, endpoint) => {
    return chain.catch(() => {
      return httpGet(endpoint.url, ms).then(({ body }) => {
        const parsed = endpoint.parse(endpoint.url.includes("cdn-cgi/trace") ? body : JSON.parse(body || "{}"));
        if (!parsed || !parsed.ip) {
          throw new Error("empty IP metadata");
        }
        return parsed;
      });
    });
  }, Promise.reject(new Error("start"))).catch((error) => ({ error: error.message || String(error) }));
}

async function probeService(service, ms) {
  const startedAt = Date.now();
  const probes = service.probes || [{ url: service.url, role: "page" }];
  const attempts = [];

  for (const probe of probes) {
    try {
      const response = await httpGet(probe.url, ms);
      const status = Number(response.status || 0);
      const latency = Date.now() - startedAt;
      const detail = probe.parse ? probe.parse(response.body || "") : service.parse ? service.parse(response.body || "") : "";
      const attempt = { probe, status, latency, detail };
      attempts.push(attempt);

      if (status >= 200 && status < 400) {
        const primaryBlocked = attempts.find((item) => item.probe.role === "page" && [403, 429, 451].includes(item.status));
        return {
          ...service,
          status,
          latency,
          detail: joinDetails(detail, primaryBlocked ? `主页 ${statusLabel(primaryBlocked.status)}` : ""),
          level: "ok",
          label: primaryBlocked ? "可连接(网页风控)" : "可连接",
        };
      }

      if (status === 401 && probe.role === "auth") {
        const primaryBlocked = attempts.find((item) => item.probe.role === "page" && [403, 429, 451].includes(item.status));
        return {
          ...service,
          status,
          latency,
          detail: joinDetails(detail, "认证接口可达", primaryBlocked ? `主页 ${statusLabel(primaryBlocked.status)}` : ""),
          level: "ok",
          label: primaryBlocked ? "可连接(网页风控)" : "可连接(需登录)",
        };
      }
    } catch (error) {
      attempts.push({ probe, status: 0, latency: Date.now() - startedAt, detail: error.message || String(error) });
    }
  }

  const best = attempts.find((item) => [401, 403, 407, 429, 451].includes(item.status)) || attempts[attempts.length - 1];
  if (best && [401, 403, 407, 429, 451].includes(best.status)) {
    return {
      ...service,
      status: best.status,
      latency: best.latency,
      detail: summarizeAttempts(attempts),
      level: "warn",
      label: statusLabel(best.status),
    };
  }

  return {
    ...service,
    status: best ? best.status : 0,
    latency: best ? best.latency : Date.now() - startedAt,
    detail: summarizeAttempts(attempts),
    level: "fail",
    label: "连接失败",
  };
}

function httpGet(url, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    $httpClient.get({
      url,
      timeout: ms / 1000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        Accept: "text/html,application/json,image/avif,image/webp,image/apng,*/*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Cache-Control": "no-cache",
      },
    }, (error, response, body) => {
      clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }
      resolve({
        status: response && response.status ? response.status : response && response.statusCode,
        headers: response && response.headers ? response.headers : {},
        body: body || "",
      });
    });
  });
}

function formatNodeInfo(info) {
  if (!info || info.error) {
    return `出口节点\nIP: 未知\n信息: 获取失败${info && info.error ? ` (${info.error})` : ""}`;
  }

  const location = [info.country, info.region, info.city].filter(Boolean).join(" / ");
  const network = [info.asn, info.org].filter(Boolean).join(" ");
  return [
    "出口节点",
    `IP: ${info.ip || "未知"}`,
    location ? `地区: ${location}` : "地区: 未知",
    network ? `网络: ${network}` : "",
  ].filter(Boolean).join("\n");
}

function formatResult(result) {
  const mark = result.level === "ok" ? "✓" : result.level === "warn" ? "!" : "×";
  const status = result.status ? `HTTP ${result.status}` : "无响应";
  const detail = result.detail ? ` · ${trim(result.detail, 36)}` : "";
  return `${mark} ${result.name}\n  ${result.label} · ${status} · ${result.latency} ms${detail}`;
}

function statusLabel(status) {
  const labels = {
    401: "需登录",
    403: "受限/风控",
    407: "代理认证失败",
    429: "请求过频",
    451: "地区受限",
  };
  return labels[status] || "受限";
}

function parseArgument(argument) {
  return argument.split("&").reduce((result, part) => {
    const index = part.indexOf("=");
    if (index === -1) return result;
    const key = decodeURIComponent(part.slice(0, index));
    const value = decodeURIComponent(part.slice(index + 1));
    result[key] = value;
    return result;
  }, {});
}

function matchLine(body, key) {
  const found = String(body || "").match(new RegExp(`(?:^|\\n)${key}=([^\\n]+)`));
  return found ? found[1].trim() : "";
}

function parseTrace(body) {
  return String(body || "").split("\n").reduce((result, line) => {
    const index = line.indexOf("=");
    if (index === -1) return result;
    result[line.slice(0, index)] = line.slice(index + 1).trim();
    return result;
  }, {});
}

function joinDetails() {
  return Array.prototype.slice.call(arguments).filter(Boolean).join(" / ");
}

function summarizeAttempts(attempts) {
  return attempts
    .map((item) => `${item.probe.role || "probe"}:${item.status || "失败"}`)
    .join(" ");
}

function trim(text, maxLength) {
  const value = String(text).replace(/\s+/g, " ").trim();
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}
