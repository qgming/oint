import { readFile } from "fs/promises";
import process from "process";

export interface ApplicationLog {
  path: string;
  content: string;
  truncated: boolean;
}

const MAX_LOG_BYTES = 512 * 1024;
const UTF8_DECODER = new TextDecoder();

export async function readApplicationLog(): Promise<ApplicationLog> {
  const path = process.logFile;
  if (!path) throw new Error("当前运行环境没有日志文件。请在打包后的桌面应用中查看运行日志。");
  const bytes = await readFile(path);
  return { path, ...applicationLogTail(bytes) };
}

export function applicationLogTail(bytes: Uint8Array): Pick<ApplicationLog, "content" | "truncated"> {
  const start = Math.max(0, bytes.byteLength - MAX_LOG_BYTES);
  let contentStart = start;
  if (start > 0 && bytes[start - 1] !== 10) {
    const nextLine = bytes.indexOf(10, start);
    if (nextLine >= 0 && nextLine + 1 < bytes.byteLength) contentStart = nextLine + 1;
    else {
      while (contentStart < bytes.byteLength && (bytes[contentStart] & 0xc0) === 0x80) contentStart += 1;
    }
  }
  return { content: UTF8_DECODER.decode(bytes.subarray(contentStart)), truncated: start > 0 };
}
