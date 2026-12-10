import type { Root, RootContent } from "hast";
import {
  type ComponentProps,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  defaultComponents,
  defaultRehypePlugins,
  type ExtraProps,
  type StreamdownProps,
} from "streamdown";
import { Markdown } from "@/renderer/components/markdown";
import { cn } from "@/renderer/lib/utils";
import type { WorkbenchApi } from "@/shared/workbench";
import type { UIStrings } from "./strings";

const localOrigin = "https://oint-project-markdown.invalid";
const localPrefix = `${localOrigin}/file/`;
const headingPrefix = "project-markdown-";

function hasControlCharacters(value: string) {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function forbiddenPathSegment(segment: string) {
  return segment.includes(":") || hasControlCharacters(segment) || /[/\\]/.test(segment);
}

type LocalTarget = { path: string; fragment?: string };
type ResolvedUrl = ({ kind: "local" } & LocalTarget) | { kind: "external"; url: string };

/** Keep URL decoding and dot segments separate so encoded separators cannot escape the project. */
export function resolveProjectMarkdownUrl(
  value: string,
  documentPath: string,
): ResolvedUrl | undefined {
  const reference = value.trim();
  if (!reference || hasControlCharacters(reference)) return;
  if (reference.startsWith("\\")) return;
  if (reference.startsWith("//")) {
    try {
      return { kind: "external", url: new URL(`https:${reference}`).href };
    } catch {
      return;
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(reference)) {
    if (!/^(?:https?|mailto|tel|irc|ircs|xmpp|blob|data):/i.test(reference)) return;
    return { kind: "external", url: reference };
  }
  if (reference.length > 32_768) return;

  const hashAt = reference.indexOf("#");
  const withoutHash = hashAt < 0 ? reference : reference.slice(0, hashAt);
  const queryAt = withoutHash.indexOf("?");
  const rawPath = queryAt < 0 ? withoutHash : withoutHash.slice(0, queryAt);
  try {
    const fragment = hashAt < 0 ? undefined : decodeURIComponent(reference.slice(hashAt + 1));
    if (!rawPath) return { kind: "local", path: documentPath, fragment };
    const segments = rawPath.startsWith("/")
      ? []
      : documentPath.replaceAll("\\", "/").split("/").slice(0, -1);
    for (const encoded of rawPath.replaceAll("\\", "/").split("/")) {
      const segment = decodeURIComponent(encoded);
      if (forbiddenPathSegment(segment)) return;
      if (!segment || segment === ".") continue;
      if (segment === "..") {
        if (!segments.length) return;
        segments.pop();
      } else segments.push(segment);
    }
    const path = segments.join("/");
    if (!path || path.length > 32_768) return;
    return { kind: "local", path, fragment };
  } catch {
    return;
  }
}

function localUrl(target: LocalTarget) {
  return (
    localPrefix +
    target.path.split("/").map(encodeURIComponent).join("/") +
    (target.fragment === undefined ? "" : `#${encodeURIComponent(target.fragment)}`)
  );
}

function localTarget(value: string | undefined): LocalTarget | undefined {
  if (!value?.startsWith(localPrefix)) return;
  try {
    const url = new URL(value);
    if (url.origin !== localOrigin || !url.pathname.startsWith("/file/")) return;
    const segments = url.pathname.slice("/file/".length).split("/").map(decodeURIComponent);
    if (
      !segments.length ||
      segments.some(
        (segment) =>
          !segment || segment === "." || segment === ".." || forbiddenPathSegment(segment),
      )
    )
      return;
    return {
      path: segments.join("/"),
      fragment: value.includes("#") ? decodeURIComponent(url.hash.slice(1)) : undefined,
    };
  } catch {
    return;
  }
}

function nodeText(node: Root | RootContent): string {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(nodeText).join("") : "";
}

function adaptProjectMarkdown(documentPath: string) {
  return (tree: Root) => {
    const headings = new Set<string>();
    const visit = (node: Root | RootContent) => {
      if (node.type === "element") {
        if (/^h[1-6]$/.test(node.tagName)) {
          const base =
            nodeText(node)
              .toLowerCase()
              .trim()
              .replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, "")
              .replace(/\s+/g, "-") || "section";
          let slug = base;
          for (let suffix = 1; headings.has(slug); suffix++) slug = `${base}-${suffix}`;
          headings.add(slug);
          node.properties.id ??= `${headingPrefix}${slug}`;
          node.properties["data-project-heading"] = slug;
        }
        const attribute = node.tagName === "a" ? "href" : node.tagName === "img" ? "src" : null;
        if (attribute && typeof node.properties[attribute] === "string") {
          const target = resolveProjectMarkdownUrl(node.properties[attribute], documentPath);
          // Harden still checks the rewritten URL; rejected paths become its readable blocked indicator.
          node.properties[attribute] =
            target?.kind === "local" ? localUrl(target) : (target?.url ?? "");
        }
      }
      if ("children" in node) for (const child of node.children) visit(child);
    };
    visit(tree);
  };
}

function scrollFragment(article: HTMLElement | null, fragment: string | undefined) {
  if (!article) return;
  if (!fragment) {
    article.scrollTop = 0;
    return;
  }
  const target = [...article.querySelectorAll<HTMLElement>("[id], [data-project-heading]")].find(
    (element) =>
      element.id === fragment ||
      element.id === `user-content-${fragment}` ||
      element.getAttribute("data-project-heading") === fragment,
  );
  target?.scrollIntoView({ block: "start", inline: "nearest" });
}

type MarkdownResources = {
  readImage: (path: string) => Promise<string>;
  navigate: (target: LocalTarget) => void;
  text: UIStrings;
};
const Resources = createContext<MarkdownResources | null>(null);

function ProjectMarkdownImage({
  node,
  src,
  srcSet,
  className,
  alt,
  ...props
}: ComponentProps<"img"> & ExtraProps) {
  const resources = useContext(Resources);
  const imagePath = localTarget(src)?.path;
  const readImage = resources?.readImage;
  const [result, setResult] = useState<{
    path: string;
    reader: MarkdownResources["readImage"];
    content?: string;
    error?: string;
  }>();

  useEffect(() => {
    if (!imagePath || !readImage) return;
    let active = true;
    void readImage(imagePath).then(
      (content) => {
        if (active) setResult({ path: imagePath, reader: readImage, content });
      },
      (error: unknown) => {
        if (active)
          setResult({
            path: imagePath,
            reader: readImage,
            error: String(error instanceof Error ? error.message : error),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [imagePath, readImage]);

  const imageClass = cn("h-auto max-w-full", className);
  if (!src?.startsWith(`${localOrigin}/`))
    return <img {...props} src={src} alt={alt ?? ""} className={imageClass} />;
  const current = result?.path === imagePath && result?.reader === readImage ? result : undefined;
  if (current?.content)
    return <img {...props} src={current.content} alt={alt ?? ""} className={imageClass} />;
  return (
    <span
      className={current?.error ? "wb-error-text" : undefined}
      title={current?.error ?? resources?.text.loadingPreview}
    >
      {alt || resources?.text.fileBinary}
    </span>
  );
}

const StreamdownLink = defaultComponents.a;
function ProjectMarkdownLink({
  node,
  href,
  children,
  className,
  ...props
}: ComponentProps<"a"> & ExtraProps) {
  const resources = useContext(Resources);
  if (!href?.startsWith(`${localOrigin}/`))
    return (
      <StreamdownLink {...props} node={node} href={href} className={className}>
        {children}
      </StreamdownLink>
    );
  const target = localTarget(href);
  if (!target || !resources) return <span className={className}>{children}</span>;
  return (
    <a
      {...props}
      className={cn("text-primary underline underline-offset-4", className)}
      href={target.fragment === undefined ? "#" : `#${encodeURIComponent(target.fragment)}`}
      target={undefined}
      rel={undefined}
      download={undefined}
      onClick={(event) => {
        event.preventDefault();
        resources.navigate(target);
      }}
      onAuxClick={(event) => event.preventDefault()}
    >
      {children}
    </a>
  );
}

const components = { img: ProjectMarkdownImage, a: ProjectMarkdownLink };

export function ProjectFileMarkdown({
  api,
  projectId,
  path,
  children,
  text,
  refresh,
  fragment,
  onNavigate,
}: {
  api: WorkbenchApi;
  projectId: string;
  path: string;
  children: string;
  text: UIStrings;
  refresh: number;
  fragment?: string;
  onNavigate: (path: string, fragment?: string) => void;
}) {
  const article = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh invalidates this preview's image reads.
  const readImage = useMemo(() => {
    const reads = new Map<string, Promise<string>>();
    return (imagePath: string) => {
      let request = reads.get(imagePath);
      if (!request) {
        request = Promise.resolve()
          .then(() => api.readProjectFile(projectId, imagePath))
          .then((data) => {
            if (data.kind === "too-large") throw new Error(text.fileTooLarge);
            if (
              data.kind !== "image" ||
              !data.content ||
              !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(data.content)
            )
              throw new Error(text.fileBinary);
            return data.content;
          });
        reads.set(imagePath, request);
      }
      return request;
    };
  }, [api, projectId, refresh, text]);
  const navigate = useCallback(
    (target: LocalTarget) => {
      if (target.path === path) scrollFragment(article.current, target.fragment);
      else onNavigate(target.path, target.fragment);
    },
    [onNavigate, path],
  );
  const resources = useMemo(() => ({ readImage, navigate, text }), [readImage, navigate, text]);
  const rehypePlugins = useMemo<NonNullable<StreamdownProps["rehypePlugins"]>>(
    () => [
      ...[
        defaultRehypePlugins.raw,
        defaultRehypePlugins.sanitize,
        defaultRehypePlugins.undoubleClobberPrefix,
      ].filter((plugin) => plugin !== undefined),
      [adaptProjectMarkdown, path],
      ...[defaultRehypePlugins.harden].filter((plugin) => plugin !== undefined),
    ],
    [path],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new document or refresh must scroll after its headings render.
  useEffect(() => {
    if (fragment !== undefined) scrollFragment(article.current, fragment);
  }, [fragment, children, refresh]);

  return (
    <article ref={article} className="wb-file-markdown" aria-label={text.filePreview}>
      <Resources.Provider value={resources}>
        <Markdown
          mode="static"
          isAnimating={false}
          components={components}
          rehypePlugins={rehypePlugins}
        >
          {children}
        </Markdown>
      </Resources.Provider>
    </article>
  );
}
