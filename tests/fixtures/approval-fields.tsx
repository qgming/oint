import { mount, signal, Text, View } from "nsh";
import type { Approval } from "../../src/workbench";
import { ApprovalFields, type FormAnswers } from "../../src/conversation/approval/fields";

const request: Approval = {
  id: "approval-fields",
  sessionId: "session",
  sourceName: "Fixture Agent",
  turnId: "turn",
  summary: "Fixture approval fields",
  choices: [],
  questions: [
    {
      id: "single",
      label: "Single choice",
      description: "Choose one option",
      options: [{ id: "first", label: "First" }, { id: "second", label: "Second" }],
      required: true,
      multiple: false,
      secret: false,
      initial: "",
      initialValues: null,
      field: { kind: "string", hasOptions: true },
    },
    {
      id: "multiple",
      label: "Multiple choice",
      description: "Choose any options",
      options: [{ id: "red", label: "Red" }, { id: "blue", label: "Blue" }],
      required: false,
      multiple: true,
      secret: false,
      initial: "",
      initialValues: null,
      field: { kind: "array", hasOptions: true },
    },
    {
      id: "secret",
      label: "Secret answer",
      description: "",
      options: [],
      required: false,
      multiple: false,
      secret: true,
      initial: "",
      initialValues: null,
      field: { kind: "string", hasOptions: false },
    },
  ],
  form: true,
  formErrors: [],
  url: "",
};

mount(() => {
  const answers = signal<FormAnswers>([null, null, null]);
  return <View class="gap-2 p-4">
    <ApprovalFields request={request} disabled={false} answers={answers()} issues={[]} onChange={(index, value) => {
      answers.update((current) => current.map((answer, position) => position === index ? value : answer));
    }} />
    <Text testID="approval-field-answers">{JSON.stringify(answers().slice(0, 2))}</Text>
    <Text testID="approval-secret-length">{String(answers()[2]?.[0]?.length ?? 0)}</Text>
  </View>;
});
