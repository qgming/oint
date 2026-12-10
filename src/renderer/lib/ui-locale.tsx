import { createContext, type ReactNode, useContext, useMemo } from "react";

export type UILanguage = "zh-CN" | "en-US";

const UILocale = createContext<UILanguage>("en-US");

const zhCN: Readonly<Record<string, string>> = {
  Close: "关闭",
  Copy: "复制",
  Copied: "已复制",
  "Scroll to end": "滚动到底部",
  "Scroll to start": "滚动到顶部",
  text: "文本",
  "Copy Code": "复制代码",
  "Download file": "下载文件",
  "Download diagram": "下载图表",
  "Download diagram as SVG": "下载 SVG 图表",
  "Download diagram as PNG": "下载 PNG 图表",
  "Download diagram as MMD": "下载 MMD 图表",
  "View fullscreen": "全屏查看",
  "Exit fullscreen": "退出全屏",
  "Zoom in": "放大",
  "Zoom out": "缩小",
  "Reset zoom and pan": "重置缩放与平移",
  "Mermaid chart": "Mermaid 图表",
  "Failed to render Mermaid chart": "无法渲染 Mermaid 图表",
  "Loading diagram…": "正在加载图表…",
  "Show source": "查看源码",
  "Show diagram": "查看图表",
  "Copy table": "复制表格",
  "Copy table as Markdown": "复制 Markdown 表格",
  "Copy table as CSV": "复制 CSV 表格",
  "Copy table as TSV": "复制 TSV 表格",
  "Download table": "下载表格",
  "Download table as CSV": "下载 CSV 表格",
  "Download table as Markdown": "下载 Markdown 表格",
  "Image not available": "图片不可用",
  "Download image": "下载图片",
  "Open external link?": "打开外部链接？",
  "You're about to visit an external website.": "即将访问外部网站。",
  "Copy link": "复制链接",
  "Open link": "打开链接",
};

export function UILocaleProvider({
  language,
  children,
}: {
  language: UILanguage;
  children: ReactNode;
}) {
  return <UILocale.Provider value={language}>{children}</UILocale.Provider>;
}

export function useUIStrings() {
  const language = useContext(UILocale);
  return useMemo(
    () => (text: string) => (language === "zh-CN" ? (zhCN[text] ?? text) : text),
    [language],
  );
}
