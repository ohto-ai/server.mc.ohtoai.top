/**
 * Minecraft Java 服务器的 SRV 解析（通过 Cloudflare DoH）。
 *
 * 当管理员没有显式填写端口时，先查询 `_minecraft._tcp.<host>` 的 SRV 记录，
 * 再按优先级 / 权重选择目标；没有记录或查询失败时回退到 25565。
 * 握手包仍携带用户填写的原始主机名与端口，与原生客户端行为一致。
 */

export const DEFAULT_MINECRAFT_PORT = 25565;
export const SRV_TIMEOUT_MS = 2000;
const DOH_URL = "https://cloudflare-dns.com/dns-query";

export interface ResolvedTarget {
  connectHost: string;
  connectPort: number;
  srv: boolean;
  /** 握手包里应携带的主机名 / 端口（原样，不替换为 SRV 目标）。 */
  handshakeHost: string;
  handshakePort: number;
}

export function isIpLiteral(host: string): boolean {
  return host.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

interface SrvRecord {
  priority: number;
  weight: number;
  port: number;
  target: string;
}

/** 通过 Cloudflare DoH 查询 _minecraft._tcp.<host> 的 SRV 记录。 */
export async function lookupMinecraftSrv(
  host: string,
  timeoutMs: number = SRV_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
): Promise<{ target: string; port: number } | null> {
  const queryName = `_minecraft._tcp.${host}`;
  const url = `${DOH_URL}?name=${encodeURIComponent(queryName)}&type=SRV`;
  const response = await fetchImpl(url, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) return null;

  const payload = (await response.json()) as { Answer?: unknown };
  if (!Array.isArray(payload.Answer)) return null;

  const records: SrvRecord[] = [];
  for (const raw of payload.Answer) {
    if (!raw || typeof raw !== "object") continue;
    const answer = raw as Record<string, unknown>;
    if (answer.type !== 33 || typeof answer.data !== "string") continue;
    const parts = answer.data.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const priority = Number(parts[0]);
    const weight = Number(parts[1]);
    const port = Number(parts[2]);
    let target = parts[3];
    if (target.endsWith(".")) target = target.slice(0, -1);
    if (
      !Number.isInteger(priority) ||
      !Number.isInteger(weight) ||
      !Number.isInteger(port) ||
      priority < 0 ||
      weight < 0 ||
      port < 1 ||
      port > 65535
    ) {
      continue;
    }
    if (!target || target.length > 253 || !/^[a-zA-Z0-9.-]+$/.test(target)) continue;
    if (target.split(".").some((label) => label.length === 0 || label.length > 63)) continue;
    records.push({ priority, weight, port, target: target.toLowerCase() });
  }
  if (records.length === 0) return null;

  const minPriority = Math.min(...records.map((record) => record.priority));
  const candidates = records.filter((record) => record.priority === minPriority);
  const totalWeight = candidates.reduce((sum, record) => sum + record.weight, 0);
  let selected = candidates[0];
  if (totalWeight > 0) {
    let ticket = Math.random() * totalWeight;
    for (const candidate of candidates) {
      ticket -= candidate.weight;
      if (ticket < 0) {
        selected = candidate;
        break;
      }
    }
  }
  return { target: selected.target, port: selected.port };
}

export async function resolveJavaTarget(
  host: string,
  port: number | null,
  srvTimeoutMs: number = SRV_TIMEOUT_MS,
  fetchImpl: typeof fetch = fetch,
): Promise<ResolvedTarget> {
  if (port !== null) {
    return {
      connectHost: host,
      connectPort: port,
      srv: false,
      handshakeHost: host,
      handshakePort: port,
    };
  }
  if (!isIpLiteral(host)) {
    try {
      const srv = await lookupMinecraftSrv(host, srvTimeoutMs, fetchImpl);
      if (srv) {
        return {
          connectHost: srv.target,
          connectPort: srv.port,
          srv: true,
          handshakeHost: host,
          handshakePort: DEFAULT_MINECRAFT_PORT,
        };
      }
    } catch {
      // SRV 查询失败时按默认端口直连，不影响后续检测。
    }
  }
  return {
    connectHost: host,
    connectPort: DEFAULT_MINECRAFT_PORT,
    srv: false,
    handshakeHost: host,
    handshakePort: DEFAULT_MINECRAFT_PORT,
  };
}
