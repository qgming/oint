import { Folder, FolderOpen, ImagePlus, LoaderCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import { Input } from "@/renderer/components/ui/input";
import type { WorkbenchApi, WorkbenchProject } from "@/shared/workbench";
import { Modal } from "./Modal";
import type { UIStrings } from "./strings";
import "./ProjectDialog.css";

type Operation = "directory" | "icon" | "save";

function directoryName(directory: string) {
  const segments = directory.split(/[\\/]/).filter(Boolean);
  return (segments.at(-1) || directory).slice(0, 160);
}

export function ProjectDialog({
  api,
  text,
  project,
  onSaved,
  onClose,
}: {
  api: WorkbenchApi;
  text: UIStrings;
  project?: WorkbenchProject;
  onSaved: (project: WorkbenchProject) => void;
  onClose: () => void;
}) {
  const id = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const pending = useRef<Operation | null>(null);
  const suggestedName = useRef("");
  const [name, setName] = useState(project?.name ?? "");
  const [directory, setDirectory] = useState(project?.path ?? "");
  const [icon, setIcon] = useState(project?.icon);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [error, setError] = useState("");
  const busy = operation !== null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function perform(next: Operation, action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = next;
    setOperation(next);
    setError("");
    try {
      await action();
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = null;
      if (mounted.current) setOperation(null);
    }
  }

  function close() {
    if (pending.current !== "save") onClose();
  }

  async function chooseDirectory() {
    await perform("directory", async () => {
      const selected = await api.pickProjectDirectory();
      if (!mounted.current || !selected) return;
      const previousSuggestion = suggestedName.current;
      const nextSuggestion = directoryName(selected);
      suggestedName.current = nextSuggestion;
      setDirectory(selected);
      setName((current) =>
        !current.trim() || current === previousSuggestion ? nextSuggestion : current,
      );
    });
  }

  async function chooseIcon() {
    await perform("icon", async () => {
      const selected = await api.pickProjectIcon();
      if (mounted.current && selected) setIcon(selected);
    });
  }

  async function save() {
    if (!name.trim() || !directory) return;
    await perform("save", async () => {
      const appearance = { name: name.trim(), ...(icon ? { icon } : {}) };
      const saved = project
        ? await api.updateProject(project.id, appearance)
        : await api.addProject(directory, appearance);
      if (mounted.current) onSaved(saved);
    });
  }

  return (
    <Modal
      title={project ? text.editProject : text.openProject}
      closeLabel={text.close}
      className="wb-project-modal"
      initialFocus={nameInput}
      onClose={close}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="wb-modal-body wb-project-form">
          <div className="wb-project-identity">
            <div className="wb-project-logo-field">
              <Button
                variant="unstyled"
                size="unstyled"
                type="button"
                className="wb-project-logo-picker"
                aria-label={icon ? text.changeProjectIcon : text.chooseProjectIcon}
                title={icon ? text.changeProjectIcon : text.chooseProjectIcon}
                disabled={busy}
                onClick={() => void chooseIcon()}
              >
                {operation === "icon" ? (
                  <LoaderCircle className="size-6 wb-spinning" aria-hidden="true" />
                ) : icon ? (
                  <img src={icon} alt="" className="wb-project-logo-preview" />
                ) : (
                  <Folder className="size-7" aria-hidden="true" />
                )}
                <span className="wb-project-logo-badge" aria-hidden="true">
                  <ImagePlus className="size-3" />
                </span>
              </Button>
            </div>
            <label className="wb-field wb-project-name-field" htmlFor={`${id}-name`}>
              <span>{text.projectName}</span>
              <Input
                ref={nameInput}
                id={`${id}-name`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={text.projectNamePlaceholder}
                autoComplete="off"
                disabled={busy}
                required
                maxLength={160}
              />
            </label>
          </div>
          {icon && (
            <Button
              variant="unstyled"
              size="unstyled"
              type="button"
              className="wb-text-button wb-project-logo-reset"
              disabled={busy}
              onClick={() => setIcon(undefined)}
            >
              {text.resetProjectIcon}
            </Button>
          )}
          <div className="wb-field wb-project-directory-field">
            <label htmlFor={`${id}-directory`}>{text.projectDirectory}</label>
            {project ? (
              <>
                <Input
                  id={`${id}-directory`}
                  value={directory}
                  readOnly
                  title={directory}
                  aria-describedby={`${id}-directory-hint`}
                />
                <p id={`${id}-directory-hint`} className="wb-muted wb-project-directory-hint">
                  {text.projectDirectoryFixed}
                </p>
              </>
            ) : (
              <Button
                variant="unstyled"
                size="unstyled"
                type="button"
                id={`${id}-directory`}
                className={`wb-project-directory-picker${directory ? " has-directory" : ""}`}
                aria-label={directory ? text.changeProjectDirectory : text.chooseProjectDirectory}
                title={directory || undefined}
                disabled={busy}
                onClick={() => void chooseDirectory()}
              >
                {operation === "directory" ? (
                  <LoaderCircle className="size-4 wb-spinning" aria-hidden="true" />
                ) : (
                  <FolderOpen className="size-4" aria-hidden="true" />
                )}
                <span>{directory || text.projectDirectoryPlaceholder}</span>
              </Button>
            )}
          </div>
          {error && (
            <p className="wb-error-text wb-project-form-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="wb-modal-footer">
          <Button
            variant="unstyled"
            size="unstyled"
            type="button"
            className="wb-button"
            disabled={operation === "save"}
            onClick={close}
          >
            {text.cancel}
          </Button>
          <Button
            variant="unstyled"
            size="unstyled"
            type="submit"
            className="wb-button wb-button-primary"
            disabled={busy || !name.trim() || !directory}
          >
            {operation === "save" ? text.saving : project ? text.save : text.openProject}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
