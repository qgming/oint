import { ArrowLeft, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/renderer/components/ui/code-block";
import { truncateLabel } from "@/renderer/lib/utils";
import type {
  ProjectDiffFile,
  ProjectDiffStatus,
  ProjectDiff as ProjectDiffSummary,
  WorkbenchApi,
  WorkbenchProject,
} from "@/shared/workbench";
import type { UIStrings } from "./strings";

function splitPath(path: string) {
  const slash = path.lastIndexOf("/");
  return slash < 0
    ? { name: path, dir: "" }
    : { name: path.slice(slash + 1), dir: path.slice(0, slash + 1) };
}

const statusLetters: Record<ProjectDiffStatus, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflicted: "!",
};

export function diffStatusLabel(status: ProjectDiffStatus, text: UIStrings) {
  if (status === "modified") return text.diffModified;
  if (status === "added") return text.diffAdded;
  if (status === "deleted") return text.diffDeleted;
  if (status === "renamed") return text.diffRenamed;
  if (status === "untracked") return text.diffUntracked;
  return text.diffConflicted;
}

function DiffLines({ patch }: { patch: string }) {
  return (
    <>
      {patch.split("\n").map((line, index) => {
        const variant =
          line.startsWith("+++") || line.startsWith("---")
            ? "default"
            : line.startsWith("+")
              ? "added"
              : line.startsWith("-")
                ? "removed"
                : "default";
        return (
          <CodeBlockLine
            // biome-ignore lint/suspicious/noArrayIndexKey: diff line order is authoritative and may contain duplicates.
            key={index}
            variant={variant}
          >
            {line}
          </CodeBlockLine>
        );
      })}
    </>
  );
}

export function DiffPreview({
  api,
  projectId,
  file,
  text,
  staged,
  revision = 0,
}: {
  api: WorkbenchApi;
  projectId: string;
  file: ProjectDiffFile;
  text: UIStrings;
  staged?: boolean;
  revision?: number;
}) {
  const [state, setState] = useState<{ data?: string; error?: string }>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new summary can have identical file metadata but different patch contents.
  useEffect(() => {
    if (file.binary) {
      setState({ data: "" });
      return;
    }
    let active = true;
    setState({});
    const patch =
      staged === undefined
        ? api.projectDiffPatch(projectId, file.path, file.oldPath, file.status)
        : api.projectDiffPatch(projectId, file.path, file.oldPath, file.status, staged);
    void patch.then(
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
  }, [api, projectId, file, staged, revision]);
  if (state.error)
    return (
      <p className="wb-inspector-notice wb-error-text" role="alert">
        {state.error}
      </p>
    );
  if (file.binary) return <p className="wb-inspector-notice">{text.diffBinary}</p>;
  if (state.data === undefined)
    return (
      <p className="wb-inspector-notice" role="status">
        <LoaderCircle className="wb-spinning" size={14} />
        {text.loadingPreview}
      </p>
    );
  return (
    <CodeBlock size="sm" className="wb-file-code" data-native-diff={file.path}>
      <CodeBlockHeader>
        <CodeBlockTitle title={file.path}>{truncateLabel(file.path, 12)}</CodeBlockTitle>
        <span className="wb-diff-count" data-kind="added">
          +{file.added}
        </span>
        <span className="wb-diff-count" data-kind="removed">
          −{file.removed}
        </span>
        <CodeBlockActions>
          <CodeBlockCopyButton value={state.data} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap>
        <DiffLines patch={state.data} />
      </CodeBlockContent>
    </CodeBlock>
  );
}

export function ProjectDiff({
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
  const [selection, setSelection] = useState<ProjectDiffFile | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [visited, setVisited] = useState(visible);
  const [state, setState] = useState<{ data?: ProjectDiffSummary; error?: string }>({});
  const [previewRevision, setPreviewRevision] = useState(0);
  useEffect(() => {
    if (visible) setVisited(true);
  }, [visible]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refresh reloads the summary.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setState({});
    void api.projectDiff(project.id).then(
      (data) => {
        if (!active) return;
        setState({ data });
        setPreviewRevision((revision) => revision + 1);
        setSelection((current) =>
          current ? (data.files.find((file) => file.path === current.path) ?? null) : null,
        );
      },
      (error: unknown) => {
        if (!active) return;
        setState({ error: String(error instanceof Error ? error.message : error) });
        setSelection(null);
      },
    );
    return () => {
      active = false;
    };
  }, [api, project.id, visible, refresh]);
  if (!visited) return null;
  return (
    <div className="wb-project-files wb-project-diff">
      <div className="wb-inspector-toolbar">
        {selection && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={text.backToDiff}
            title={text.backToDiff}
            onClick={() => setSelection(null)}
          >
            <ArrowLeft />
          </Button>
        )}
        <span className="wb-inspector-path" title={selection?.path ?? project.name}>
          {selection ? truncateLabel(selection.path, 12) : project.name}
        </span>
        {state.data?.git && state.data.files.length > 0 && (
          <span className="wb-diff-total" title={text.diffSummary}>
            <span data-kind="added">+{state.data.added}</span>
            <span data-kind="removed">−{state.data.removed}</span>
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={text.refreshDiff}
          title={text.refreshDiff}
          onClick={() => setRefresh(refresh + 1)}
        >
          <RefreshCw />
        </Button>
      </div>
      <nav className="wb-file-tree" hidden={selection !== null} aria-label={text.projectDiff}>
        {state.error && (
          <div className="wb-inspector-notice" role="alert">
            <p>{state.error}</p>
            <Button variant="ghost" size="sm" onClick={() => setRefresh(refresh + 1)}>
              {text.retry}
            </Button>
          </div>
        )}
        {!state.data && !state.error && (
          <div className="wb-inspector-notice" role="status">
            <LoaderCircle className="wb-spinning" size={14} />
            {text.loadingPreview}
          </div>
        )}
        {state.data && !state.data.git && (
          <p className="wb-inspector-notice">{text.notGitRepository}</p>
        )}
        {state.data?.git && state.data.files.length === 0 && (
          <p className="wb-inspector-notice">{text.noChanges}</p>
        )}
        {state.data?.files.map((file) => {
          const { name, dir } = splitPath(file.path);
          return (
            <Button
              key={`${file.status}:${file.path}`}
              variant="ghost"
              size="sm"
              className="wb-file-row wb-diff-row"
              title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
              aria-label={`${diffStatusLabel(file.status, text)}: ${file.path}, +${file.added}, −${file.removed}`}
              onClick={() => setSelection(file)}
            >
              <span className="wb-diff-path wb-file-label">
                <span className="wb-file-label-name">{name}</span>
                {dir && <span className="wb-file-label-dir">{dir}</span>}
              </span>
              <span className="wb-diff-count" data-kind="added">
                +{file.added}
              </span>
              <span className="wb-diff-count" data-kind="removed">
                −{file.removed}
              </span>
              <span className="wb-diff-status" data-status={file.status}>
                {statusLetters[file.status]}
              </span>
            </Button>
          );
        })}
        {state.data?.truncated && <p className="wb-inspector-notice">{text.diffTruncated}</p>}
      </nav>
      {selection && (
        <DiffPreview
          key={`${selection.status}:${selection.path}`}
          api={api}
          projectId={project.id}
          file={selection}
          text={text}
          revision={previewRevision}
        />
      )}
    </div>
  );
}
