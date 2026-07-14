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
    probes: [
      {
        url: "https://chatgpt.com/cdn-cgi/trace",
        method: "GET",
        role: "trace",
        parse: (body) => {
          const loc = matchLine(body, "loc");
          return loc ? `Cloudflare LOC ${loc}` : "";
        },
      },
      { url: "https://chatgpt.com/", method: "HEAD", role: "page" },
    ],
  },
  {
    key: "claude",
    name: "Claude",
    probes: [
      { url: "https://claude.ai/", method: "HEAD", role: "page" },
      { url: "https://claude.ai/favicon.ico", method: "HEAD", role: "asset" },
      { url: "https://claude.ai/api/organizations", method: "HEAD", role: "auth" },
    ],
  },
  {
    key: "gemini",
    name: "Gemini",
    probes: [{ url: "https://gemini.google.com/", method: "HEAD", role: "page" }],
  },
  {
    key: "copilot",
    name: "Microsoft Copilot",
    probes: [{ url: "https://copilot.microsoft.com/", method: "HEAD", role: "page" }],
  },
  {
    key: "perplexity",
    name: "Perplexity",
    probes: [{ url: "https://www.perplexity.ai/", method: "HEAD", role: "page" }],
  },
  {
    key: "grok",
    name: "Grok",
    probes: [{ url: "https://grok.com/", method: "HEAD", role: "page" }],
  },
  {
    key: "meta",
    name: "Meta AI",
    probes: [{ url: "https://www.meta.ai/", method: "HEAD", role: "page" }],
  },
  {
    key: "poe",
    name: "Poe",
    probes: [
      { url: "https://poe.com/", method: "HEAD", role: "page" },
      { url: "https://poe.com/favicon.ico", method: "HEAD", role: "asset" },
      { url: "https://poe.com/api/settings", method: "HEAD", role: "api" },
    ],
  },
  {
    key: "huggingface",
    name: "Hugging Face",
    probes: [{ url: "https://huggingface.co/", method: "HEAD", role: "page" }],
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
      type: "trace",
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
      url: "https://api.ipify.org?format=json",
      type: "json",
      parse: (data) => ({
        ip: data.ip,
        country: "",
        region: "",
        city: "",
        asn: "",
        org: "ipify",
      }),
    },
    {
      url: "https://ipwho.is/",
      type: "json",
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
      type: "json",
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
      type: "json",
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
      type: "json",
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
      return httpRequest(endpoint.url, ms, { method: "GET", accept: "application/json,text/plain,*/*" }).then(({ body, status }) => {
        if (status < 200 || status >= 400) {
          throw new Error(`HTTP ${status}`);
        }
        const parsed = endpoint.parse(endpoint.type === "json" ? parseJsonBody(body) : body);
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
  const probes = service.probes || [{ url: service.url, method: "HEAD", role: "page" }];
  const attempts = [];

  for (const probe of probes) {
    try {
      const response = await httpRequest(probe.url, ms, { method: probe.method || "HEAD" });
      const status = Number(response.status || 0);
      const latency = Date.now() - startedAt;
      const headerDetail = inspectResponseHeaders(response.headers);
      const bodyDetail = probe.parse ? probe.parse(response.body || "") : service.parse ? service.parse(response.body || "") : "";
      const detail = joinDetails(bodyDetail, headerDetail);
      const verdict = classifyStatus(status, response.headers);
      const attempt = { probe, status, latency, detail, verdict };
      attempts.push(attempt);

      if (verdict.level === "ok") {
        const primaryBlocked = attempts.find((item) => item.probe.role === "page" && item.verdict && item.verdict.level === "warn");
        const authLabel = status === 401 ? "可连接(需登录)" : "可连接";
        return {
          ...service,
          status,
          latency,
          detail: joinDetails(detail, primaryBlocked ? `主页 ${primaryBlocked.verdict.label}` : ""),
          level: "ok",
          label: primaryBlocked ? "可连接(网页风控)" : authLabel,
        };
      }
    } catch (error) {
      attempts.push({ probe, status: 0, latency: Date.now() - startedAt, detail: error.message || String(error) });
    }
  }

  const best = attempts.find((item) => item.verdict && item.verdict.level === "warn") ||
    attempts.find((item) => item.verdict && item.verdict.level === "fail") ||
    attempts[attempts.length - 1];
  if (best && best.verdict && best.verdict.level === "warn") {
    return {
      ...service,
      status: best.status,
      latency: best.latency,
      detail: joinDetails(best.detail, summarizeAttempts(attempts)),
      level: "warn",
      label: best.verdict.label,
    };
  }

  return {
    ...service,
    status: best ? best.status : 0,
    latency: best ? best.latency : Date.now() - startedAt,
    detail: joinDetails(best && best.detail, summarizeAttempts(attempts)),
    level: "fail",
    label: best && best.verdict ? best.verdict.label : "连接失败",
  };
}

function httpRequest(url, ms, options) {
  const method = String((options && options.method) || "GET").toUpperCase();
  const clientMethod = method === "HEAD" && typeof $httpClient !== "undefined" && typeof $httpClient.head === "function" ? "head" : "get";
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    const request = {
      url,
      method,
      timeout: ms / 1000,
      "auto-redirect": true,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        Accept: options && options.accept ? options.accept : "text/html,application/json,image/avif,image/webp,image/apng,*/*",
        "Accept-Encoding": "identity",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Cache-Control": "no-cache",
        "Sec-Fetch-Dest": method === "HEAD" ? "document" : "empty",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
      },
    };

    $httpClient[clientMethod](request, (error, response, body) => {
      clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }
      if (args.debug === "1") {
        console.log(`${method} ${url} -> ${response && (response.status || response.statusCode)}`);
        console.log(JSON.stringify(response && response.headers ? response.headers : {}));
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
    301: "重定向",
    302: "重定向",
    307: "重定向",
    308: "重定向",
    401: "可达/需登录",
    403: "WAF/浏览器验证",
    407: "代理认证失败",
    429: "可达/请求过频",
    451: "地区受限",
  };
  return labels[status] || "";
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

function parseJsonBody(body) {
  const value = String(body || "").trim();
  if (!value || (value[0] !== "{" && value[0] !== "[")) {
    throw new Error(`not JSON: ${trim(value, 24)}`);
  }
  return JSON.parse(value);
}

function classifyStatus(status, headers) {
  if (status >= 200 && status < 400) {
    return { level: "ok", label: statusLabel(status) || "可连接" };
  }

  if (status === 401) {
    return { level: "ok", label: statusLabel(status) };
  }

  if (status === 403) {
    return { level: "warn", label: isCloudflareChallenge(headers) ? "Cloudflare 验证" : statusLabel(status) };
  }

  if (status === 429) {
    return { level: "warn", label: statusLabel(status) };
  }

  if (status === 451) {
    return { level: "fail", label: statusLabel(status) };
  }

  if (status === 407) {
    return { level: "fail", label: statusLabel(status) };
  }

  return { level: "fail", label: status ? "不可用" : "连接失败" };
}

function inspectResponseHeaders(headers) {
  const normalized = normalizeHeaders(headers);
  if (normalized["cf-mitigated"]) {
    return `CF ${normalized["cf-mitigated"]}`;
  }
  if (normalized["cf-ray"] && normalized.server && normalized.server.indexOf("cloudflare") !== -1) {
    return "Cloudflare";
  }
  return "";
}

function isCloudflareChallenge(headers) {
  const normalized = normalizeHeaders(headers);
  return Boolean(
    normalized["cf-mitigated"] ||
    normalized["cf-chl-out"] ||
    normalized["cf-ray"] ||
    (normalized.server && normalized.server.indexOf("cloudflare") !== -1)
  );
}

function normalizeHeaders(headers) {
  return Object.keys(headers || {}).reduce((result, key) => {
    result[String(key).toLowerCase()] = String(headers[key]).toLowerCase();
    return result;
  }, {});
}

function joinDetails() {
  return Array.prototype.slice.call(arguments).filter(Boolean).join(" / ");
}

function summarizeAttempts(attempts) {
  return attempts
    .map((item) => `${item.probe.role || "probe"}:${item.probe.method || "HEAD"}:${item.status || "失败"}`)
    .join(" ");
}

function trim(text, maxLength) {
  const value = String(text).replace(/\s+/g, " ").trim();
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}
