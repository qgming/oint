import { Popover } from "@base-ui/react/popover";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  Tag,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import { Input } from "@/renderer/components/ui/input";
import type {
  GitBranches,
  GitBranch as GitBranchInfo,
  GitRefKind,
  ProjectDiff,
  WorkbenchApi,
} from "@/shared/workbench";
import type { UIStrings } from "./strings";

type SectionKey = "local" | "remote" | "tags";

function branchMeta(item: GitBranchInfo, language: string) {
  if (item.current && item.upstream) return item.upstream;
  if (!item.updatedAt) return "";
  return new Intl.DateTimeFormat(language === "en-US" ? "en-US" : "zh-CN", {
    month: "short",
    day: "numeric",
  }).format(item.updatedAt);
}

function BranchSection({
  title,
  items,
  kind,
  expanded,
  text,
  language,
  disabled,
  onToggle,
  onSelect,
}: {
  title: string;
  items: GitBranchInfo[];
  kind: GitRefKind;
  expanded: boolean;
  text: UIStrings;
  language: string;
  disabled: boolean;
  onToggle: () => void;
  onSelect: (name: string, kind: GitRefKind) => void;
}) {
  return (
    <div className="wb-branch-section">
      <Button
        variant="unstyled"
        size="unstyled"
        className="wb-branch-section-header"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span>{title}</span>
        <span className="wb-branch-section-count">{items.length}</span>
      </Button>
      {expanded &&
        (items.length ? (
          items.map((item) => (
            <Button
              key={item.name}
              variant="unstyled"
              size="unstyled"
              className="wb-branch-row"
              data-current={item.current === true}
              title={item.name}
              aria-label={item.name}
              disabled={disabled}
              onClick={() => onSelect(item.name, kind)}
            >
              {item.current ? (
                <Check size={13} className="wb-branch-current" />
              ) : kind === "tag" ? (
                <Tag size={13} />
              ) : (
                <GitBranch size={13} />
              )}
              <span className="wb-branch-row-name">{item.name}</span>
              <span className="wb-branch-row-meta">{branchMeta(item, language)}</span>
            </Button>
          ))
        ) : (
          <p className="wb-branch-empty">{text.noMatchingBranches}</p>
        ))}
    </div>
  );
}

export function GitBranchMenu({
  api,
  projectId,
  branch,
  text,
  language,
  disabled,
  runMutation,
  reportError,
}: {
  api: WorkbenchApi;
  projectId: string;
  branch: string;
  text: UIStrings;
  language: string;
  disabled: boolean;
  runMutation(action: () => Promise<ProjectDiff>): Promise<ProjectDiff>;
  reportError: (error: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranches | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<Record<SectionKey, boolean>>({
    local: true,
    remote: false,
    tags: false,
  });
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setBranches(null);
    setError("");
    void api.gitBranches(projectId).then(
      (data) => {
        if (active) setBranches(data);
      },
      (reason: unknown) => {
        if (active) setError(String(reason instanceof Error ? reason.message : reason));
      },
    );
    return () => {
      active = false;
    };
  }, [api, open, projectId]);
  const term = query.trim().toLowerCase();
  const match = (name: string) => !term || name.toLowerCase().includes(term);
  const local = branches?.local.filter((item) => match(item.name)) ?? [];
  const remote = branches?.remote.filter((item) => match(item.name)) ?? [];
  const tags = branches?.tags.filter((item) => match(item.name)) ?? [];
  const createName = query.trim();
  const exact =
    (branches?.local.some((item) => item.name.toLowerCase() === term) ?? false) ||
    (branches?.remote.some((item) => item.name.toLowerCase() === term) ?? false) ||
    (branches?.tags.some((item) => item.name.toLowerCase() === term) ?? false);
  async function run(action: () => Promise<ProjectDiff>) {
    if (busy || disabled) return;
    setBusy(true);
    try {
      await runMutation(action);
      setOpen(false);
      setQuery("");
    } catch (reason) {
      reportError(reason);
    } finally {
      setBusy(false);
    }
  }
  function checkout(name: string, kind: GitRefKind) {
    void run(() => api.gitCheckout(projectId, name, kind));
  }
  function create() {
    if (!createName) {
      inputRef.current?.focus();
      return;
    }
    void run(() => api.gitCreateBranch(projectId, createName));
  }
  function submit() {
    if (!createName) return;
    if (!exact) {
      create();
      return;
    }
    const found =
      local.find((item) => item.name.toLowerCase() === term) ??
      remote.find((item) => item.name.toLowerCase() === term) ??
      tags.find((item) => item.name.toLowerCase() === term);
    if (!found) return;
    const kind: GitRefKind = local.includes(found)
      ? "local"
      : remote.includes(found)
        ? "remote"
        : "tag";
    checkout(found.name, kind);
  }
  const show = (key: SectionKey) => term.length > 0 || expanded[key];
  const nothing =
    branches !== null &&
    local.length === 0 &&
    remote.length === 0 &&
    tags.length === 0 &&
    !createName;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setQuery("");
      }}
    >
      <Popover.Trigger
        render={
          <Button
            variant="unstyled"
            size="unstyled"
            className="wb-git-branch"
            aria-label={`${text.branch}: ${branch}`}
            title={`${text.branch}: ${branch}`}
            disabled={disabled}
          />
        }
      >
        <GitBranch size={14} />
        <span className="wb-git-branch-name">{branch}</span>
        <ChevronDown size={13} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="wb-branch-positioner"
        >
          <Popover.Popup className="wb-branch-panel" aria-label={text.branch}>
            <div className="wb-branch-search">
              <Search size={13} />
              <Input
                ref={inputRef}
                className="wb-branch-input"
                value={query}
                placeholder={text.searchBranches}
                aria-label={text.searchBranches}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
            </div>
            <div className="wb-branch-actions">
              <Button
                variant="unstyled"
                size="unstyled"
                className="wb-branch-action"
                disabled={busy || disabled}
                onClick={() => void run(() => api.gitPull(projectId))}
              >
                <ArrowDownToLine size={14} />
                {text.pull}
              </Button>
              <Button
                variant="unstyled"
                size="unstyled"
                className="wb-branch-action"
                disabled={busy || disabled}
                onClick={() => void run(() => api.gitPush(projectId))}
              >
                <ArrowUpFromLine size={14} />
                {text.push}
              </Button>
              <Button
                variant="unstyled"
                size="unstyled"
                className="wb-branch-action"
                disabled={busy || disabled}
                onClick={() => void run(() => api.gitFetch(projectId))}
              >
                <RefreshCw size={14} />
                {text.fetch}
              </Button>
              <Button
                variant="unstyled"
                size="unstyled"
                className="wb-branch-action"
                disabled={busy || disabled}
                onClick={create}
              >
                <Plus size={14} />
                {text.newBranch}
              </Button>
            </div>
            <div className="wb-branch-list">
              {createName && !exact && (
                <Button
                  variant="unstyled"
                  size="unstyled"
                  className="wb-branch-create"
                  disabled={busy || disabled}
                  onClick={create}
                >
                  <Plus size={13} />
                  {text.createBranch.replace("{name}", createName)}
                </Button>
              )}
              {error && <p className="wb-branch-empty">{error}</p>}
              {!branches && !error && (
                <p className="wb-branch-empty" role="status">
                  <LoaderCircle className="wb-spinning" size={13} />
                </p>
              )}
              {branches && nothing && <p className="wb-branch-empty">{text.noMatchingBranches}</p>}
              {branches && local.length > 0 && (
                <BranchSection
                  title={text.localBranches}
                  items={local}
                  kind="local"
                  expanded={show("local")}
                  text={text}
                  language={language}
                  disabled={busy}
                  onToggle={() => setExpanded((current) => ({ ...current, local: !current.local }))}
                  onSelect={checkout}
                />
              )}
              {branches && remote.length > 0 && (
                <BranchSection
                  title={text.remoteBranches}
                  items={remote}
                  kind="remote"
                  expanded={show("remote")}
                  text={text}
                  language={language}
                  disabled={busy}
                  onToggle={() =>
                    setExpanded((current) => ({ ...current, remote: !current.remote }))
                  }
                  onSelect={checkout}
                />
              )}
              {branches && tags.length > 0 && (
                <BranchSection
                  title={text.tags}
                  items={tags}
                  kind="tag"
                  expanded={show("tags")}
                  text={text}
                  language={language}
                  disabled={busy}
                  onToggle={() => setExpanded((current) => ({ ...current, tags: !current.tags }))}
                  onSelect={checkout}
                />
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
