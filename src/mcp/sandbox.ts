// Código que roda no Dynamic Worker (sem rede). Adaptado de createOpenApiSandboxCode do
// @cloudflare/codemode 0.5.11 (MIT, © Cloudflare): o spec vai embutido e as $ref são resolvidas na primeira
// chamada a codemode.spec(); codemode.request() só existe quando a tool permite chamar a API.
import { normalizeCode } from '@cloudflare/codemode';

export function sandboxCode(code: string, spec: unknown, withRequest: boolean): string {
  const normalized = normalizeCode(code);
  const specJson = JSON.stringify(spec).replace(/</g, '\\u003c');
  const request = withRequest ? ',\n  request: async (options) => await __host.request(options)' : '';
  return `async () => {
const __rawSpec = ${specJson};
const __refCache = new Map();
const __resolveRefs = (obj, root, seen = new Set()) => {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map((item) => __resolveRefs(item, root, seen));
  if (typeof obj.$ref === "string") {
    const ref = obj.$ref;
    if (seen.has(ref)) return { $circular: ref };
    if (!ref.startsWith("#/")) return obj;
    if (__refCache.has(ref)) return structuredClone(__refCache.get(ref));
    seen.add(ref);
    let resolved = root;
    for (const part of ref.slice(2).split("/").map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))) resolved = resolved?.[part];
    const result = __resolveRefs(resolved, root, seen);
    seen.delete(ref);
    __refCache.set(ref, result);
    return structuredClone(result);
  }
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = __resolveRefs(v, root, seen);
  return out;
};
let __resolvedSpec;
const codemode = {
  spec: async () => (__resolvedSpec ??= __resolveRefs(__rawSpec, __rawSpec))${request}
};
return await (${normalized})();
}`;
}
