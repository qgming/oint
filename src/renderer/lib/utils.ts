import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const labelSegments = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function truncateLabel(value: string, limit: number) {
  const characters = Array.from(labelSegments.segment(value), (item) => item.segment);
  return characters.length > limit ? `${characters.slice(0, limit).join("")}…` : value;
}
