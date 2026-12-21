export function agentDisplayName(value: string): string {
  const name = value.trim().split(/[\\/]+/).filter(Boolean).at(-1) || "";
  if (!name) return "";
  return /^(?:root|home|users?)$/i.test(name) ? "子智能体" : name;
}
