import {
  ArrowLeft,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  Link,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";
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
import type { UIStrings } from "./strings";

type FileTreeProps = {
  api: WorkbenchApi;
  projectId: string;
  text: UIStrings;
  refresh: number;
  onSelect: (path: string) => void;
};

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
}: {
  api: WorkbenchApi;
  projectId: string;
  path: string;
  text: UIStrings;
  refresh: number;
}) {
  const [state, setState] = useState<{ data?: ProjectFilePreview; error?: string }>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh rereads the file from disk.
  useEffect(() => {
    let active = true;
    setState({});
    void api.readProjectFile(projectId, path).then(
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
  }, [api, projectId, path, refresh]);
  if (state.error)
    return (
      <p className="wb-inspector-notice wb-error-text" role="alert">
        {state.error}
      </p>
    );
  if (!state.data)
    return (
      <p className="wb-inspector-notice" role="status">
        {text.loadingPreview}
      </p>
    );
  const { data } = state;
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
            onClick={() => setSelection(null)}
          >
            <ArrowLeft />
          </Button>
        )}
        <span className="wb-inspector-path" title={selection ?? project.name}>
          {selection ? truncateLabel(selection.split("/").at(-1) ?? selection, 10) : project.name}
        </span>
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
          onSelect={setSelection}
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
        />
      )}
    </div>
  );
}
