import { ShieldQuestion } from "lucide-react";
import { useId, useState } from "react";
import { type ApprovalAnswer, type ApprovalRequest, BACKEND_LABELS } from "@/shared/workbench";
import type { UIStrings } from "./strings";

export function ApprovalCard({
  request,
  text,
  respond,
}: {
  request: ApprovalRequest;
  text: UIStrings;
  respond: (id: string, answer: ApprovalAnswer) => Promise<void>;
}) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const prefix = useId();
  async function submit(choice: string) {
    setBusy(true);
    setError("");
    try {
      await respond(request.id, {
        choice,
        answers,
        ...(extra.trim() ? { text: extra.trim() } : {}),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setBusy(false);
    }
  }
  return (
    <section className="wb-approval" aria-label={text.pendingApproval}>
      <div className="wb-approval-heading">
        <ShieldQuestion size={19} />
        <div>
          <strong>{request.title}</strong>
          <small>
            {text.approvalSource} {BACKEND_LABELS[request.backend]}
          </small>
        </div>
      </div>
      <p className="wb-approval-description">{request.description}</p>
      {request.questions?.map((question) => (
        <fieldset className="wb-question" key={question.id} disabled={busy}>
          <legend>{question.label}</legend>
          {question.options?.length ? (
            question.options.map((option) => (
              <label className="wb-question-option" key={option.id}>
                <input
                  type={question.multiple ? "checkbox" : "radio"}
                  name={`${prefix}-${question.id}`}
                  checked={(answers[question.id] ?? []).includes(option.id)}
                  onChange={(event) =>
                    setAnswers((previous) => ({
                      ...previous,
                      [question.id]: question.multiple
                        ? event.target.checked
                          ? [...(previous[question.id] ?? []), option.id]
                          : (previous[question.id] ?? []).filter((id) => id !== option.id)
                        : [option.id],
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
            <input
              className="wb-input"
              aria-label={question.label}
              type={question.secret ? "password" : "text"}
              autoComplete="off"
              value={answers[question.id]?.[0] ?? ""}
              onChange={(event) =>
                setAnswers((previous) => ({ ...previous, [question.id]: [event.target.value] }))
              }
            />
          )}
        </fieldset>
      ))}
      {request.kind === "question" && (
        <label className="wb-field">
          <span>{text.otherAnswer}</span>
          <textarea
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
          <button
            key={choice.id}
            type="button"
            className={index === 0 ? "wb-button wb-button-primary" : "wb-button"}
            disabled={busy}
            onClick={() => void submit(choice.id)}
          >
            {busy ? text.submitting : choice.label}
          </button>
        ))}
      </div>
    </section>
  );
}
