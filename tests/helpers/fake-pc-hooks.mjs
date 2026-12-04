// Module hook for tests: the bots' computer backend (server/vmc.mjs) is replaced by tests/helpers/fake-pc.mjs, so the
// real tool handlers of server/agent.mjs run end to end without podman or a virtual machine.
export async function resolve(specifier, context, next) {
  if (/(^|\/)vmc?\.mjs$/.test(specifier) && /\/server\/pc\.mjs$/.test(context.parentURL || '')) return { url: new URL('./fake-pc.mjs', import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
}
