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
    url: "https://claude.ai/login",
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
    url: "https://poe.com/",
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
  const title = `通用AI检测 ${okCount}/${results.length}`;
  const iconColor = okCount === results.length ? "#22a06b" : okCount ? "#f5a524" : "#d93025";
  const lines = [
    formatNodeInfo(nodeInfo),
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
      return httpGet(endpoint.url, ms).then(({ body }) => endpoint.parse(JSON.parse(body || "{}")));
    });
  }, Promise.reject(new Error("start"))).catch((error) => ({ error: error.message || String(error) }));
}

async function probeService(service, ms) {
  const startedAt = Date.now();
  try {
    const response = await httpGet(service.url, ms);
    const status = Number(response.status || 0);
    const latency = Date.now() - startedAt;
    const detail = service.parse ? service.parse(response.body || "") : "";

    if (status >= 200 && status < 400) {
      return { ...service, status, latency, detail, level: "ok", label: "可访问" };
    }

    if ([401, 403, 407, 429, 451].includes(status)) {
      return { ...service, status, latency, detail, level: "warn", label: statusLabel(status) };
    }

    return { ...service, status, latency, detail, level: "fail", label: "不可用" };
  } catch (error) {
    return {
      ...service,
      status: 0,
      latency: Date.now() - startedAt,
      detail: error.message || String(error),
      level: "fail",
      label: "连接失败",
    };
  }
}

function httpGet(url, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    $httpClient.get({
      url,
      timeout: ms / 1000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        Accept: "text/html,application/json,text/plain,*/*",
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
    return `节点: 信息获取失败${info && info.error ? ` (${info.error})` : ""}`;
  }

  const location = [info.country, info.region, info.city].filter(Boolean).join(" / ");
  const network = [info.asn, info.org].filter(Boolean).join(" ");
  return [
    `节点: ${info.ip || "未知 IP"}`,
    location ? `地区: ${location}` : "",
    network ? `网络: ${network}` : "",
  ].filter(Boolean).join("\n");
}

function formatResult(result) {
  const mark = result.level === "ok" ? "✅" : result.level === "warn" ? "⚠️" : "❌";
  const status = result.status ? `HTTP ${result.status}` : "无响应";
  const detail = result.detail ? ` · ${trim(result.detail, 36)}` : "";
  return `${mark} ${result.name}: ${result.label} · ${status} · ${result.latency} ms${detail}`;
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

function trim(text, maxLength) {
  const value = String(text).replace(/\s+/g, " ").trim();
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}
