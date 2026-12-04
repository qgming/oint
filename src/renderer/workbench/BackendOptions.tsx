import { useEffect, useState } from "react";
import type { BackendId, BackendOptions, Choice, WorkbenchApi } from "@/shared/workbench";
import { permissionLabel } from "./permissions";
import type { UIStrings } from "./strings";

export function useBackendOptions(
  api: WorkbenchApi,
  backend: BackendId,
  projectId: string | undefined,
  executable: string,
  enabled = true,
) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ options?: BackendOptions; loading: boolean; error: string }>(
    { loading: enabled, error: "" },
  );
  // A path change or explicit refresh requires a new native query even for the same backend.
  // biome-ignore lint/correctness/useExhaustiveDependencies: executable/revision invalidate the current CLI catalog.
  useEffect(() => {
    let active = true;
    setState({ loading: enabled, error: "" });
    if (enabled)
      void api.backendOptions(backend, projectId).then(
        (options) => {
          if (active) setState({ options, loading: false, error: "" });
        },
        (reason) => {
          if (active)
            setState({
              loading: false,
              error: reason instanceof Error ? reason.message : String(reason),
            });
        },
      );
    return () => {
      active = false;
    };
  }, [api, backend, projectId, executable, enabled, revision]);
  return { ...state, refresh: () => setRevision((value) => value + 1) };
}

export function NativeSelect({
  id,
  label,
  value,
  choices,
  disabled,
  onChange,
  text,
  className,
  defaultLabel,
  unavailableLabel,
  loading,
}: {
  id?: string;
  label?: string;
  value: string;
  choices: Choice[];
  disabled?: boolean;
  onChange: (value: string) => void;
  text: UIStrings;
  className?: string;
  defaultLabel?: string;
  unavailableLabel?: string;
  loading?: boolean;
}) {
  return (
    <select
      id={id}
      aria-label={label}
      className={className}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{defaultLabel || text.nativeDefault}</option>
      {value && !choices.some((choice) => choice.id === value) && (
        <option value={value} disabled>
          {unavailableLabel || value}
          {loading ? "" : ` (${text.unavailable})`}
        </option>
      )}
      {choices.map((choice) => (
        <option key={choice.id} value={choice.id} title={choice.description}>
          {choice.label}
        </option>
      ))}
    </select>
  );
}

export function PermissionSelect({
  backend,
  options,
  ...props
}: Omit<Parameters<typeof NativeSelect>[0], "choices"> & {
  backend: BackendId;
  options?: BackendOptions;
}) {
  return (
    <NativeSelect
      {...props}
      defaultLabel={
        options?.defaultPermission
          ? `${props.text.defaultOption} (${permissionLabel(backend, options.defaultPermission, props.text)})`
          : props.text.nativeDefault
      }
      unavailableLabel={permissionLabel(backend, props.value, props.text)}
      choices={(options?.permissionModes ?? []).map(({ id }) => ({
        id,
        label: permissionLabel(backend, id, props.text),
      }))}
    />
  );
}
