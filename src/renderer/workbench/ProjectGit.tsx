import { ArrowLeft, Check, ChevronDown, ChevronRight, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import { Checkbox } from "@/renderer/components/ui/checkbox";
import { Textarea } from "@/renderer/components/ui/textarea";
import { truncateLabel } from "@/renderer/lib/utils";
import type {
  ProjectDiff,
  ProjectDiffFile,
  ProjectDiffStatus,
  WorkbenchApi,
  WorkbenchProject,
} from "@/shared/workbench";
import { GitBranchMenu } from "./GitBranchMenu";
import { DiffPreview, diffStatusLabel } from "./ProjectDiff";
import type { UIStrings } from "./strings";

type GroupKind = "staged" | "changes" | "untracked";

const statusLetters: Record<ProjectDiffStatus, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflicted: "!",
};

function codeStatus(code: string | undefined): ProjectDiffStatus {
  if (!code || code === " ") return "modified";
  if (code === "?") return "untracked";
  if (code === "U") return "conflicted";
  if (code === "A" || code === "C") return "added";
  if (code === "D") return "deleted";
  if (code === "R") return "renamed";
  return "modified";
}

function hasStaged(file: ProjectDiffFile) {
  return file.index !== undefined && file.index !== " " && file.index !== "?";
}

function hasWorktree(file: ProjectDiffFile) {
  return file.worktree !== undefined && file.worktree !== " ";
}

function fileStats(file: ProjectDiffFile, staged: boolean) {
  return staged
    ? { added: file.stagedAdded ?? 0, removed: file.stagedRemoved ?? 0 }
    : { added: file.worktreeAdded ?? 0, removed: file.worktreeRemoved ?? 0 };
}

function selectedFile(file: ProjectDiffFile, staged: boolean) {
  return {
    file: {
      ...file,
      ...fileStats(file, staged),
      status: codeStatus(staged ? file.index : file.worktree),
    },
    staged,
  };
}

function groupStats(files: ProjectDiffFile[], staged: boolean) {
  return files.reduce(
    (total, file) => {
      const stats = fileStats(file, staged);
      return { added: total.added + stats.added, removed: total.removed + stats.removed };
    },
    { added: 0, removed: 0 },
  );
}

function gitPaths(file: ProjectDiffFile) {
  return file.oldPath ? [file.oldPath, file.path] : [file.path];
}

function splitPath(path: string) {
  const slash = path.lastIndexOf("/");
  return slash < 0
    ? { name: path, dir: "" }
    : { name: path.slice(slash + 1), dir: path.slice(0, slash + 1) };
}

function GitFileRow({
  file,
  staged,
  text,
  busy,
  onSelect,
  onToggle,
}: {
  file: ProjectDiffFile;
  staged: boolean;
  text: UIStrings;
  busy: boolean;
  onSelect: () => void;
  onToggle: () => void;
}) {
  const stats = fileStats(file, staged);
  const code = staged ? file.index : file.worktree;
  const status = codeStatus(code);
  const { name, dir } = splitPath(file.path);
  return (
    <div className="wb-git-file">
      <Checkbox
        className="wb-git-check"
        checked={staged}
        disabled={busy}
        aria-label={`${staged ? text.unstage : text.stage}: ${file.path}`}
        onCheckedChange={() => onToggle()}
      />
      <Button
        variant="ghost"
        size="sm"
        className="wb-file-row wb-diff-row wb-git-file-row"
        title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        aria-label={`${diffStatusLabel(status, text)}: ${file.path}, +${stats.added}, −${stats.removed}`}
        onClick={onSelect}
      >
        <span className="wb-file-label">
          <span className="wb-file-label-name">{name}</span>
          {dir && <span className="wb-file-label-dir">{dir}</span>}
        </span>
        {stats.added > 0 && (
          <span className="wb-diff-count" data-kind="added">
            +{stats.added}
          </span>
        )}
        {stats.removed > 0 && (
          <span className="wb-diff-count" data-kind="removed">
            −{stats.removed}
          </span>
        )}
        <span className="wb-diff-status" data-status={status} title={diffStatusLabel(status, text)}>
          {statusLetters[status]}
        </span>
      </Button>
    </div>
  );
}

function GitGroupHeader({
  title,
  files,
  staged,
  collapsed,
  text,
  busy,
  onCollapse,
  onToggleAll,
}: {
  title: string;
  files: ProjectDiffFile[];
  staged: boolean;
  collapsed: boolean;
  text: UIStrings;
  busy: boolean;
  onCollapse: () => void;
  onToggleAll: () => void;
}) {
  const stats = groupStats(files, staged);
  return (
    <div className="wb-git-group-header">
      <Button
        variant="unstyled"
        size="unstyled"
        className="wb-git-group-toggle"
        aria-label={title}
        aria-expanded={!collapsed}
        title={title}
        onClick={onCollapse}
      >
        {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
      </Button>
      <Checkbox
        className="wb-git-check"
        checked={staged}
        disabled={busy}
        aria-label={`${staged ? text.unstageAll : text.stageAll}: ${title}`}
        onCheckedChange={() => onToggleAll()}
      />
      <span className="wb-git-group-title">
        {title}
        <span className="wb-git-group-count">{files.length}</span>
      </span>
      <span className="wb-git-group-stats">
        {stats.added > 0 && <span data-kind="added">+{stats.added}</span>}
        {stats.removed > 0 && <span data-kind="removed">−{stats.removed}</span>}
      </span>
    </div>
  );
}

export function ProjectGit({
  api,
  project,
  text,
  language,
  visible,
  reportError,
}: {
  api: WorkbenchApi;
  project: WorkbenchProject;
  text: UIStrings;
  language: string;
  visible: boolean;
  reportError: (error: unknown) => void;
}) {
  const [selection, setSelectionState] = useState<{
    file: ProjectDiffFile;
    staged: boolean;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const generation = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const [visited, setVisited] = useState(visible);
  const [collapsed, setCollapsed] = useState<Record<GroupKind, boolean>>({
    staged: false,
    changes: false,
    untracked: false,
  });
  const [state, setState] = useState<{ data?: ProjectDiff; error?: string }>({});
  const [previewRevision, setPreviewRevision] = useState(0);
  const applyDiff = useCallback((data: ProjectDiff) => {
    setState({ data });
    setPreviewRevision((revision) => revision + 1);
    setSelectionState((current) => {
      if (!current) return null;
      const file = data.files.find(
        (file) =>
          file.path === current.file.path && (current.staged ? hasStaged(file) : hasWorktree(file)),
      );
      return file ? selectedFile(file, current.staged) : null;
    });
  }, []);
  const mutate = useCallback(
    async (action: (publish: (data: ProjectDiff) => void) => Promise<ProjectDiff>) => {
      if (busyRef.current)
        throw new Error("Git 操作正在进行中。 / Another Git operation is in progress.");
      busyRef.current = true;
      setBusy(true);
      const request = ++generation.current;
      const publish = (data: ProjectDiff) => {
        if (request === generation.current) applyDiff(data);
      };
      try {
        const data = await action(publish);
        publish(data);
        return data;
      } catch (error) {
        // The mutation invalidated any pending scan. Reload even when it
        // fails, so an initial/loading summary does not remain pending.
        setRefresh((value) => value + 1);
        throw error;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [applyDiff],
  );
  useEffect(() => {
    if (visible) setVisited(true);
  }, [visible]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refresh reloads the repository state.
  useEffect(() => {
    if (!visible || busyRef.current) return;
    let active = true;
    const request = ++generation.current;
    setState({});
    void api.projectDiff(project.id).then(
      (data) => {
        if (active && request === generation.current) applyDiff(data);
      },
      (error: unknown) => {
        if (!active || request !== generation.current) return;
        setState({ error: String(error instanceof Error ? error.message : error) });
        setSelectionState(null);
      },
    );
    return () => {
      active = false;
    };
  }, [api, project.id, visible, refresh, applyDiff]);
  const data = state.data;
  const gitState = data?.git ? data.gitState : undefined;
  const stagedFiles = useMemo(() => data?.files.filter(hasStaged) ?? [], [data]);
  const changedFiles = useMemo(
    () => data?.files.filter((file) => hasWorktree(file) && file.status !== "untracked") ?? [],
    [data],
  );
  const untrackedFiles = useMemo(
    () => data?.files.filter((file) => file.status === "untracked") ?? [],
    [data],
  );
  if (!visited) return null;
  const branch = gitState?.branch ?? gitState?.head ?? "";
  const upstream = gitState?.upstream ?? "";
  const ahead = gitState?.ahead ?? 0;
  const behind = gitState?.behind ?? 0;
  const canCommit =
    data?.git === true && message.trim().length > 0 && (stagedFiles.length > 0 || amend);
  const commitLabel =
    stagedFiles.length > 0
      ? text.commitCount.replace("{count}", String(stagedFiles.length))
      : text.commit;
  const groups = (
    [
      { kind: "staged", title: text.stagedChanges, files: stagedFiles },
      { kind: "changes", title: text.unstagedChanges, files: changedFiles },
      { kind: "untracked", title: text.untrackedFiles, files: untrackedFiles },
    ] satisfies { kind: GroupKind; title: string; files: ProjectDiffFile[] }[]
  ).filter((group) => group.files.length > 0);
  async function run(action: () => Promise<ProjectDiff>) {
    if (busyRef.current) return;
    try {
      await mutate(action);
    } catch (error) {
      reportError(error);
    }
  }
  function stage(file: ProjectDiffFile) {
    void run(() => api.gitStage(project.id, gitPaths(file)));
  }
  function unstage(file: ProjectDiffFile) {
    void run(() => api.gitUnstage(project.id, gitPaths(file)));
  }
  function toggleFile(file: ProjectDiffFile, staged: boolean) {
    if (staged) unstage(file);
    else stage(file);
  }
  function toggleGroup(kind: GroupKind, files: ProjectDiffFile[]) {
    const paths = files.flatMap(gitPaths);
    if (!paths.length) return;
    void run(() =>
      kind === "staged" ? api.gitUnstage(project.id, paths) : api.gitStage(project.id, paths),
    );
  }
  async function commit() {
    if (!canCommit || busyRef.current) return;
    try {
      await mutate(() => api.gitCommit(project.id, message.trim(), amend));
      setMessage("");
      setAmend(false);
    } catch (error) {
      reportError(error);
    }
  }
  async function commitAndPush() {
    if (!canCommit || busyRef.current) return;
    try {
      await mutate(async (publish) => {
        publish(await api.gitCommit(project.id, message.trim(), amend));
        setMessage("");
        setAmend(false);
        return api.gitPush(project.id);
      });
    } catch (error) {
      reportError(error);
    }
  }
  return (
    <div className="wb-project-files wb-project-git">
      <div className="wb-inspector-toolbar">
        {selection ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={text.backToDiff}
            title={text.backToDiff}
            onClick={() => setSelectionState(null)}
          >
            <ArrowLeft />
          </Button>
        ) : (
          <GitBranchMenu
            api={api}
            projectId={project.id}
            branch={branch || project.name}
            text={text}
            language={language}
            disabled={busy}
            runMutation={(action) => mutate(action)}
            reportError={reportError}
          />
        )}
        {selection ? (
          <span className="wb-inspector-path" title={selection.file.path}>
            {truncateLabel(selection.file.path, 12)}
          </span>
        ) : (
          <span className="wb-inspector-path" />
        )}
        {!selection && (ahead > 0 || behind > 0) && (
          <span
            className="wb-git-divergence"
            title={[
              upstream,
              ahead > 0 ? text.aheadCount.replace("{count}", String(ahead)) : "",
              behind > 0 ? text.behindCount.replace("{count}", String(behind)) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {ahead > 0 && <span>↑{ahead}</span>}
            {behind > 0 && <span>↓{behind}</span>}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={text.refreshDiff}
          title={text.refreshDiff}
          disabled={busy}
          onClick={() => setRefresh(refresh + 1)}
        >
          <RefreshCw />
        </Button>
      </div>
      <nav className="wb-file-tree wb-git-list" hidden={selection !== null} aria-label={text.git}>
        {state.error && (
          <div className="wb-inspector-notice" role="alert">
            <p>{state.error}</p>
            <Button variant="ghost" size="sm" onClick={() => setRefresh(refresh + 1)}>
              {text.retry}
            </Button>
          </div>
        )}
        {!data && !state.error && (
          <div className="wb-inspector-notice" role="status">
            <LoaderCircle className="wb-spinning" size={14} />
            {text.loadingPreview}
          </div>
        )}
        {data && !data.git && <p className="wb-inspector-notice">{text.notGitRepository}</p>}
        {data?.git && data.files.length === 0 && (
          <p className="wb-inspector-notice">{text.noChanges}</p>
        )}
        {data?.git &&
          groups.map((group) => {
            const staged = group.kind === "staged";
            const isCollapsed = collapsed[group.kind];
            return (
              <section className="wb-git-group" key={group.kind} aria-label={group.title}>
                <GitGroupHeader
                  title={group.title}
                  files={group.files}
                  staged={staged}
                  collapsed={isCollapsed}
                  text={text}
                  busy={busy}
                  onCollapse={() =>
                    setCollapsed((current) => ({ ...current, [group.kind]: !current[group.kind] }))
                  }
                  onToggleAll={() => toggleGroup(group.kind, group.files)}
                />
                {!isCollapsed &&
                  group.files.map((file) => (
                    <GitFileRow
                      key={`${group.kind}:${file.status}:${file.path}`}
                      file={file}
                      staged={staged}
                      text={text}
                      busy={busy}
                      onSelect={() => setSelectionState(selectedFile(file, staged))}
                      onToggle={() => toggleFile(file, staged)}
                    />
                  ))}
              </section>
            );
          })}
        {data?.truncated && <p className="wb-inspector-notice">{text.diffTruncated}</p>}
      </nav>
      {!selection && data?.git && (
        <div className="wb-git-commit">
          <label className="wb-git-amend">
            <input
              type="checkbox"
              checked={amend}
              disabled={busy}
              onChange={(event) => setAmend(event.target.checked)}
            />
            <span>{text.amend}</span>
          </label>
          <Textarea
            className="wb-git-message"
            rows={2}
            value={message}
            placeholder={text.commitMessagePlaceholder}
            aria-label={text.commitMessage}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                void commit();
              }
            }}
          />
          <div className="wb-git-commit-footer">
            <Button
              variant="unstyled"
              size="unstyled"
              className="wb-button wb-button-primary wb-button-small wb-git-commit-button"
              disabled={!canCommit || busy}
              aria-label={commitLabel}
              onClick={() => void commit()}
            >
              <Check size={13} />
              {commitLabel}
            </Button>
            <Button
              variant="unstyled"
              size="unstyled"
              className="wb-button wb-button-small wb-git-commit-push"
              disabled={!canCommit || busy}
              aria-label={text.commitAndPush}
              onClick={() => void commitAndPush()}
            >
              {text.commitAndPush}
            </Button>
          </div>
        </div>
      )}
      {selection && (
        <DiffPreview
          key={`${selection.staged}:${selection.file.status}:${selection.file.path}`}
          api={api}
          projectId={project.id}
          file={selection.file}
          text={text}
          staged={selection.staged}
          revision={previewRevision}
        />
      )}
    </div>
  );
}
