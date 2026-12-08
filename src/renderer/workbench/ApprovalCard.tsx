import { ExternalLink, ShieldQuestion } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/renderer/components/ui/button";
import { Checkbox } from "@/renderer/components/ui/checkbox";
import { Input } from "@/renderer/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/renderer/components/ui/radio-group";
import { Textarea } from "@/renderer/components/ui/textarea";
import {
  type ElicitationIssue,
  initialElicitationAnswers,
  validateElicitationAnswers,
} from "@/shared/elicitation";
import { type ApprovalAnswer, type ApprovalRequest, BACKEND_LABELS } from "@/shared/workbench";
import type { UIStrings } from "./strings";

function authorizationUrl(value: string | undefined): string | undefined {
  if (!value || Array.from(value).some((character) => character.charCodeAt(0) <= 32))
    return undefined;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function issueText(issue: ElicitationIssue, text: UIStrings): string {
  const labels: Record<ElicitationIssue["code"], string> = {
    required: text.formRequired,
    invalid: text.formInvalid,
    number: text.formInvalidNumber,
    integer: text.formInvalidInteger,
    option: text.formInvalidOption,
    minimum: text.formMinimum,
    maximum: text.formMaximum,
    minLength: text.formMinLength,
    maxLength: text.formMaxLength,
    minItems: text.formMinItems,
    maxItems: text.formMaxItems,
    format: text.formInvalidFormat,
  };
  return `${labels[issue.code]}${issue.limit !== undefined ? `: ${issue.limit}` : ""}${issue.format ? `: ${issue.format}` : ""}`;
}

export function ApprovalCard({
  request,
  memberName,
  text,
  respond,
}: {
  request: ApprovalRequest;
  memberName?: string;
  text: UIStrings;
  respond: (id: string, answer: ApprovalAnswer) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, string[]>>(() =>
    request.form ? initialElicitationAnswers(request.questions ?? []) : {},
  );
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [issues, setIssues] = useState<ElicitationIssue[]>([]);
  const prefix = useId();
  const nativeUrl = authorizationUrl(request.url);
  const unsupported = !!request.form?.errors?.length;
  async function submit(choice: string) {
    if (request.form && choice === "accept") {
      if (unsupported) return;
      const validation = validateElicitationAnswers(request.questions ?? [], answers);
      setIssues(validation.issues);
      if (validation.issues.length) return;
    }
    setBusy(true);
    setError("");
    try {
      await respond(request.id, {
        choice,
        answers,
        ...(!request.form && extra.trim() ? { text: extra.trim() } : {}),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }
  return (
    <section
      className="wb-approval"
      aria-label={text.pendingApproval}
      data-approval-id={request.id}
    >
      <div className="wb-approval-heading">
        <ShieldQuestion size={19} />
        <div>
          <strong>{request.title}</strong>
          <small>
            {text.approvalSource}{" "}
            {memberName && <span className="wb-approval-member">{memberName} · </span>}
            {BACKEND_LABELS[request.backend]}
          </small>
        </div>
      </div>
      <p className="wb-approval-description">{request.description}</p>
      {nativeUrl && (
        <a
          href={nativeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex w-fit items-center gap-1.5 rounded-md text-sm underline underline-offset-4 outline-none hover:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          {text.openAuthorization}
          <ExternalLink size={14} aria-hidden />
        </a>
      )}
      {unsupported && (
        <div role="alert" className="wb-error-text">
          <p>{text.formUnsupported}</p>
          {Array.from(new Set(request.form?.errors)).map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
      {request.questions?.map((question) => {
        const field = request.form ? question.field : undefined;
        const questionIssues = issues.filter((issue) => issue.field === question.id);
        const fieldId = `${prefix}-${question.id}`;
        const descriptionId = `${fieldId}-description`;
        const errorId = `${fieldId}-error`;
        const describedBy =
          [question.description ? descriptionId : "", questionIssues.length ? errorId : ""]
            .filter(Boolean)
            .join(" ") || undefined;
        const options =
          field?.type === "boolean"
            ? [
                { id: "true", label: text.formTrue },
                { id: "false", label: text.formFalse },
              ]
            : field || question.options?.length
              ? question.options
              : undefined;
        return (
          <fieldset className="wb-question" key={question.id} disabled={busy}>
            <legend>
              {question.label}
              {field?.required && ` (${text.formRequired})`}
            </legend>
            {question.description && <p id={descriptionId}>{question.description}</p>}
            {options ? (
              question.multiple ? (
                options.map((option) => (
                  <label
                    className="wb-question-option"
                    key={option.id}
                    htmlFor={`${prefix}-${question.id}-${option.id}`}
                  >
                    <Checkbox
                      id={`${prefix}-${question.id}-${option.id}`}
                      name={`${prefix}-${question.id}`}
                      aria-describedby={describedBy}
                      aria-invalid={questionIssues.length > 0 || undefined}
                      checked={(answers[question.id] ?? []).includes(option.id)}
                      disabled={busy}
                      onCheckedChange={(checked) =>
                        setAnswers((previous) => ({
                          ...previous,
                          [question.id]: checked
                            ? [...(previous[question.id] ?? []), option.id]
                            : (previous[question.id] ?? []).filter((id) => id !== option.id),
                        }))
                      }
                    />
                    <span>
                      {option.label}
                      {option.description && <small>{option.description}</small>}
                    </span>
                  </label>
                ))
              ) : (
                <RadioGroup
                  aria-label={question.label}
                  aria-describedby={describedBy}
                  aria-required={field?.required}
                  aria-invalid={questionIssues.length > 0 || undefined}
                  name={`${prefix}-${question.id}`}
                  value={answers[question.id]?.[0] ?? null}
                  disabled={busy}
                  onValueChange={(value) =>
                    setAnswers((previous) => ({ ...previous, [question.id]: [String(value)] }))
                  }
                >
                  {options.map((option) => (
                    <label
                      className="wb-question-option"
                      key={option.id}
                      htmlFor={`${prefix}-${question.id}-${option.id}`}
                    >
                      <RadioGroupItem
                        id={`${prefix}-${question.id}-${option.id}`}
                        value={option.id}
                      />
                      <span>
                        {option.label}
                        {option.description && <small>{option.description}</small>}
                      </span>
                    </label>
                  ))}
                </RadioGroup>
              )
            ) : (
              <Input
                className="wb-input"
                id={fieldId}
                aria-label={question.label}
                aria-describedby={describedBy}
                aria-required={field?.required}
                aria-invalid={questionIssues.length > 0 || undefined}
                type={question.secret ? "password" : "text"}
                inputMode={
                  field?.type === "number" || field?.type === "integer" ? "decimal" : undefined
                }
                autoComplete="off"
                value={answers[question.id]?.[0] ?? ""}
                onChange={(event) =>
                  setAnswers((previous) => ({ ...previous, [question.id]: [event.target.value] }))
                }
              />
            )}
            {field && !field.required && Object.hasOwn(answers, question.id) && (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                aria-label={`${text.formClear}: ${question.label}`}
                onClick={() =>
                  setAnswers((previous) =>
                    Object.fromEntries(
                      Object.entries(previous).filter(([id]) => id !== question.id),
                    ),
                  )
                }
              >
                {text.formClear}
              </Button>
            )}
            {questionIssues.length > 0 && (
              <p id={errorId} role="alert" className="wb-error-text">
                {questionIssues.map((issue) => issueText(issue, text)).join(" ")}
              </p>
            )}
          </fieldset>
        );
      })}
      {request.kind === "question" && !request.form && (
        <label className="wb-field" htmlFor={`${prefix}-extra`}>
          <span>{text.otherAnswer}</span>
          <Textarea
            id={`${prefix}-extra`}
            value={extra}
            onChange={(event) => setExtra(event.target.value)}
            rows={2}
            disabled={busy}
          />
        </label>
      )}
      {error && (
        <p role="alert" className="wb-error-text">
          {error}
        </p>
      )}
      <div className="wb-approval-actions">
        {request.choices.map((choice, index) => (
          <Button
            variant="unstyled"
            size="unstyled"
            key={choice.id}
            type="button"
            className={index === 0 ? "wb-button wb-button-primary" : "wb-button"}
            disabled={busy || (unsupported && choice.id === "accept")}
            onClick={() => void submit(choice.id)}
          >
            {busy ? text.submitting : choice.label}
          </Button>
        ))}
      </div>
    </section>
  );
}
