/**
 * 从服务器 MOTD 推导一个默认显示名称（仅用于后台名称留空时的建议）。
 * Minecraft 状态协议没有「服务器标题」字段，只能取 MOTD 第一行或回退到地址。
 */

const MAX_SUGGESTED_NAME_LENGTH = 28;

function cleanLine(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function firstMotdLine(motdClean: string | null | undefined): string {
  if (!motdClean) return "";
  return cleanLine(motdClean)
    .replace(/^[\s·・|:：-]+/g, "")
    .split(" | ")[0]
    .trim();
}

/**
 * 取 MOTD 第一行（按 " | " 取首段）作为建议名称；为空时回退到地址。
 * 超过 maxLength 个字符时截断并加省略号。
 */
export function suggestServerName(
  motdClean: string | null | undefined,
  fallback: string,
  maxLength: number = MAX_SUGGESTED_NAME_LENGTH,
): string {
  const raw = motdClean || "";
  const lines = raw
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(Boolean);
  let source = (lines[0] || "").split(" | ")[0].trim();
  if (!source) source = cleanLine(fallback) || "未命名服务器";
  const points = Array.from(source);
  if (points.length <= maxLength) return source;
  return `${points.slice(0, Math.max(1, maxLength - 1)).join("").trimEnd()}…`;
}
