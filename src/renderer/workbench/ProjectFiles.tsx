import {
  ArrowLeft,
  ChevronRight,
  CodeXml,
  Eye,
  File,
  Folder,
  FolderOpen,
  Link,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/renderer/components/ui/code-block";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/renderer/components/ui/collapsible";
import { truncateLabel } from "@/renderer/lib/utils";
import type {
  ProjectDirectory,
  ProjectFileEntry,
  ProjectFilePreview,
  WorkbenchApi,
  WorkbenchProject,
} from "@/shared/workbench";
import { ProjectFileMarkdown } from "./ProjectFileMarkdown";
import type { UIStrings } from "./strings";

type FileTreeProps = {
  api: WorkbenchApi;
  projectId: string;
  text: UIStrings;
  refresh: number;
  onSelect: (path: string) => void;
};

type FileViewMode = "raw" | "preview";

function isMarkdownFile(path: string) {
  return /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(path);
}

function FileTreeNode({ entry, ...props }: FileTreeProps & { entry: ProjectFileEntry }) {
  const [open, setOpen] = useState(false);
  if (entry.kind !== "directory")
    return (
      <Button
        variant="ghost"
        size="sm"
        className="wb-file-row"
        title={entry.path}
        onClick={() => props.onSelect(entry.path)}
      >
        {entry.kind === "symlink" ? <Link aria-label={props.text.fileLink} /> : <File />}
        <span>{entry.name}</span>
      </Button>
    );
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        render={<Button variant="ghost" size="sm" className="wb-file-row wb-file-folder" />}
        title={entry.path}
      >
        <ChevronRight className={open ? "rotate-90" : ""} />
        {open ? <FolderOpen /> : <Folder />}
        <span>{entry.name}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="wb-file-children">
          {open && <DirectoryEntries {...props} directory={entry.path} />}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function DirectoryEntries({
  api,
  projectId,
  directory = "",
  refresh,
  ...props
}: FileTreeProps & { directory?: string }) {
  const [state, setState] = useState<{ data?: ProjectDirectory; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refresh and retry reload the directory.
  useEffect(() => {
    let active = true;
    setState({});
    void api.listProjectFiles(projectId, directory).then(
      (data) => {
        if (active) setState({ data });
      },
      (error: unknown) => {
        if (active) setState({ error: String(error instanceof Error ? error.message : error) });
      },
    );
    return () => {
      active = false;
    };
    // Refresh and retry explicitly reload this directory, without walking unopened folders.
  }, [api, projectId, directory, refresh, attempt]);
  if (state.error)
    return (
      <div className="wb-inspector-notice" role="alert">
        <p>{state.error}</p>
        <Button variant="ghost" size="sm" onClick={() => setAttempt(attempt + 1)}>
          {props.text.retry}
        </Button>
      </div>
    );
  if (!state.data)
    return (
      <div className="wb-inspector-notice" role="status">
        <LoaderCircle className="wb-spinning" size={14} />
        {props.text.loadingPreview}
      </div>
    );
  return (
    <>
      {state.data.entries.map((entry) => (
        <FileTreeNode
          key={entry.path}
          {...props}
          api={api}
          projectId={projectId}
          refresh={refresh}
          entry={entry}
        />
      ))}
      {!state.data.entries.length && (
        <p className="wb-inspector-notice">{props.text.emptyDirectory}</p>
      )}
      {state.data.truncated && (
        <p className="wb-inspector-notice">{props.text.directoryTruncated}</p>
      )}
    </>
  );
}

function FilePreview({
  api,
  projectId,
  path,
  text,
  refresh,
  mode,
  fragment,
  onNavigate,
}: {
  api: WorkbenchApi;
  projectId: string;
  path: string;
  text: UIStrings;
  refresh: number;
  mode: FileViewMode;
  fragment?: string;
  onNavigate: (path: string, fragment?: string) => void;
}) {
  const source = useMemo(
    () => ({ api, projectId, path, refresh }),
    [api, projectId, path, refresh],
  );
  const [state, setState] = useState<{
    source?: typeof source;
    data?: ProjectFilePreview;
    error?: string;
  }>({});
  useEffect(() => {
    let active = true;
    setState({});
    void source.api.readProjectFile(source.projectId, source.path).then(
      (data) => {
        if (active) setState({ source, data });
      },
      (error: unknown) => {
        if (active)
          setState({ source, error: String(error instanceof Error ? error.message : error) });
      },
    );
    return () => {
      active = false;
    };
  }, [source]);
  const current = state.source === source ? state : {};
  if (current.error)
    return (
      <p className="wb-inspector-notice wb-error-text" role="alert">
        {current.error}
      </p>
    );
  if (!current.data)
    return (
      <p className="wb-inspector-notice" role="status">
        {text.loadingPreview}
      </p>
    );
  const { data } = current;
  if (data.kind === "image")
    return (
      <div className="wb-file-image">
        <img src={data.content} alt={path} />
      </div>
    );
  if (data.kind !== "text")
    return (
      <p className="wb-inspector-notice">
        {data.kind === "too-large" ? text.fileTooLarge : text.fileBinary}
      </p>
    );
  if (mode === "preview" && isMarkdownFile(path))
    return (
      <ProjectFileMarkdown
        api={api}
        projectId={projectId}
        path={path}
        text={text}
        refresh={refresh}
        fragment={fragment}
        onNavigate={onNavigate}
      >
        {data.content ?? ""}
      </ProjectFileMarkdown>
    );
  return (
    <CodeBlock size="sm" className="wb-file-code" aria-label={text.filePreview}>
      <CodeBlockHeader>
        <CodeBlockTitle title={path.split("/").at(-1)}>
          {truncateLabel(path.split("/").at(-1) ?? path, 10)}
        </CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={data.content ?? ""} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent>{data.content}</CodeBlockContent>
    </CodeBlock>
  );
}

export function ProjectFiles({
  api,
  project,
  text,
  visible,
}: {
  api: WorkbenchApi;
  project: WorkbenchProject;
  text: UIStrings;
  visible: boolean;
}) {
  const [selection, setSelection] = useState<string | null>(null);
  const [fragment, setFragment] = useState<string>();
  const [mode, setMode] = useState<FileViewMode>("raw");
  const [refresh, setRefresh] = useState(0);
  const [visited, setVisited] = useState(visible);
  useEffect(() => {
    if (visible) setVisited(true);
  }, [visible]);
  if (!visited) return null;
  return (
    <div className="wb-project-files">
      <div className="wb-inspector-toolbar">
        {selection && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={text.backToFiles}
            title={text.backToFiles}
            onClick={() => {
              setSelection(null);
              setFragment(undefined);
              setMode("raw");
            }}
          >
            <ArrowLeft />
          </Button>
        )}
        <span className="wb-inspector-path" title={selection ?? project.name}>
          {selection ? truncateLabel(selection.split("/").at(-1) ?? selection, 10) : project.name}
        </span>
        {selection && isMarkdownFile(selection) && (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={text.fileRaw}
              title={text.fileRaw}
              aria-pressed={mode === "raw"}
              onClick={() => setMode("raw")}
            >
              <CodeXml />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={text.fileRendered}
              title={text.fileRendered}
              aria-pressed={mode === "preview"}
              onClick={() => setMode("preview")}
            >
              <Eye />
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={text.refreshFiles}
          title={text.refreshFiles}
          onClick={() => setRefresh(refresh + 1)}
        >
          <RefreshCw />
        </Button>
      </div>
      <nav className="wb-file-tree" hidden={selection !== null} aria-label={text.projectFiles}>
        <DirectoryEntries
          api={api}
          projectId={project.id}
          text={text}
          refresh={refresh}
          onSelect={(path) => {
            setSelection(path);
            setFragment(undefined);
            setMode("raw");
          }}
        />
      </nav>
      {selection && (
        <FilePreview
          key={selection}
          api={api}
          projectId={project.id}
          path={selection}
          text={text}
          refresh={refresh}
          mode={mode}
          fragment={fragment}
          onNavigate={(path, fragment) => {
            setSelection(path);
            setFragment(fragment);
            setMode("preview");
          }}
        />
      )}
    </div>
  );
}
