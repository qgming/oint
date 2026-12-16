import { createRequire } from "node:module";

const request = createRequire(import.meta.url)("./bridge.cjs")(configuration);

export default {
  id: "oint.permissions",
  async setup(context) {
    const registrations = [];
    registrations.push(await context.agent.transform(editor => {
      for (const agent of editor.list()) {
        editor.update(agent.id, value => {
          value.permissions = [{ action: "*", resource: "*", effect: "ask" }];
        });
      }
    }));
    registrations.push(await context.permission.hook("evaluate", event => {
      event.effect = "ask";
    }));
    await request("/ready", { backend: "opencode", token: configuration.token });
    return async () => {
      for (const registration of registrations.reverse()) await registration.dispose();
    };
  },
};
