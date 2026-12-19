import { hanInitial } from "./han-initials";

const COLORS = [
  "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300",
  "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
] as const;

export function projectInitials(name: string): string {
  const words = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().match(/[A-Z0-9]+|[\u3400-\u9fff]/g) ?? [];
  const initials = words.length === 1 && /^[A-Z0-9]/.test(words[0]!)
    ? words[0]!.slice(0, 2)
    : words.map((word) => /^[A-Z0-9]/.test(word) ? word[0]! : hanInitial(word)).filter(Boolean).slice(0, 2).join("");
  return initials ? initials.padEnd(2, initials) : "OI";
}

export function projectAvatarColor(identity: string): string {
  let hash = 2_166_136_261;
  for (const character of identity) hash = Math.imul(hash ^ character.codePointAt(0)!, 16_777_619);
  return COLORS[(hash >>> 0) % COLORS.length]!;
}
